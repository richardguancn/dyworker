#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT_DIR="${HARBOR_AGENT_BUNDLES_DIR:-/tmp/harbor-agent-bundles}"
BASE_IMAGE="${HARBOR_BUNDLE_BASE_IMAGE:-alexgshaw/fix-git:20251031}"
NODE_MIRROR="${NVM_NODEJS_ORG_MIRROR:-https://npmmirror.com/mirrors/node}"
NPM_REGISTRY="${NPM_CONFIG_REGISTRY:-https://registry.npmmirror.com/}"
PYPI_MIRROR="${HARBOR_PYPI_MIRROR:-https://mirrors.aliyun.com/pypi/simple}"
BUNDLE_AGENTS="${HARBOR_BUNDLE_AGENTS:-dyworker dsh pi codex opencode claude}"

DYW_TARBALL="${1:-$(ls -t "$ROOT_DIR"/packages/cli/dyworker-cli-*.tgz 2>/dev/null | head -n 1)}"
if [[ -z "$DYW_TARBALL" || ! -f "$DYW_TARBALL" ]]; then
  echo "找不到 packages/cli/dyworker-cli-*.tgz，请先执行 (cd packages/cli && npm pack)" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"

echo "==> Building prebuilt linux/amd64 bundles ($BUNDLE_AGENTS) in $OUT_DIR using $BASE_IMAGE"
docker run --rm --platform linux/amd64 \
  -v "$OUT_DIR:/out" \
  -v "$DYW_TARBALL:/tmp/dyworker-cli.tgz:ro" \
  -e "NODE_MIRROR=$NODE_MIRROR" \
  -e "NPM_CONFIG_REGISTRY=$NPM_REGISTRY" \
  -e "PYPI_MIRROR=$PYPI_MIRROR" \
  -e "BUNDLE_AGENTS=$BUNDLE_AGENTS" \
  "$BASE_IMAGE" bash -euo pipefail -c '
for f in /etc/apt/sources.list /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources; do
  if [ -f "$f" ]; then sed -i -E "s#https?://(deb|security|httpredir)\\.debian\\.org#http://mirrors.aliyun.com#g" "$f" || true; fi
done
printf "Acquire::Retries \"2\";\nAcquire::http::Timeout \"15\";\nAcquire::https::Timeout \"15\";\n" > /etc/apt/apt.conf.d/99harbor-fast
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null
apt-get install -y -qq curl xz-utils ca-certificates python3 >/dev/null

rm -rf /opt/harbor-runtime
mkdir -p /opt/harbor-runtime/node

echo "--- [1] Fetching Node 22 linux-x64 ---"
NODE_TGZ=$(curl -fsSL "$NODE_MIRROR/latest-v22.x/SHASUMS256.txt" | awk "/node-v22\\.[0-9]+\\.[0-9]+-linux-x64\\.tar\\.gz/{print \$2; exit}")
if [[ -z "$NODE_TGZ" ]]; then
  echo "Failed to resolve Node 22 linux-x64 tarball from $NODE_MIRROR" >&2
  exit 1
fi
curl -fsSL "$NODE_MIRROR/latest-v22.x/$NODE_TGZ" | tar -xz -C /opt/harbor-runtime/node --strip-components=1
export PATH="/opt/harbor-runtime/node/bin:$PATH"
node --version
npm --version
tar -czf /out/node22-linux-x64.tar.gz -C / opt/harbor-runtime/node

echo "--- [2] Fetching uv/uvx linux-x64 ---"
python3 - <<PYEOF
import os, re, urllib.parse, urllib.request, zipfile

mirrors = [
    os.environ.get("PYPI_MIRROR", "https://mirrors.aliyun.com/pypi/simple").rstrip("/") + "/uv/",
    "https://pypi.tuna.tsinghua.edu.cn/simple/uv/",
]
os.makedirs("/opt/harbor-runtime/uv/bin", exist_ok=True)
whl_path = "/tmp/uv-linux-x64.whl"
downloaded = False
last_err = None
for index_url in mirrors:
    try:
        req = urllib.request.Request(index_url, headers={"User-Agent": "harbor-bundle-builder/1.0"})
        html = urllib.request.urlopen(req, timeout=20).read().decode("utf-8", "replace")
        hrefs = re.findall(r"""href=["\x27]([^"\x27]*manylinux_[^"\x27]*x86_64\.whl[^"\x27]*)["\x27]""", html)
        if not hrefs:
            continue
        whl_url = urllib.parse.urljoin(index_url, hrefs[-1].split("#", 1)[0])
        req_whl = urllib.request.Request(whl_url, headers={"User-Agent": "harbor-bundle-builder/1.0"})
        with urllib.request.urlopen(req_whl, timeout=60) as resp, open(whl_path, "wb") as f:
            while True:
                chunk = resp.read(1024 * 64)
                if not chunk:
                    break
                f.write(chunk)
        downloaded = True
        break
    except Exception as exc:
        last_err = exc
        continue

if not downloaded:
    raise SystemExit(f"Failed to fetch uv wheel from mirrors ({mirrors}): {last_err}")

with zipfile.ZipFile(whl_path) as zf:
    extracted = []
    for name in zf.namelist():
        base = os.path.basename(name)
        if base in ("uv", "uvx") and "/scripts/" in name:
            target = f"/opt/harbor-runtime/uv/bin/{base}"
            with zf.open(name) as src, open(target, "wb") as dst:
                dst.write(src.read())
            os.chmod(target, 0o755)
            extracted.append(target)
    if len(extracted) < 2:
        raise SystemExit(f"Expected uv and uvx in wheel, got: {extracted}")
PYEOF
/opt/harbor-runtime/uv/bin/uv --version
/opt/harbor-runtime/uv/bin/uvx --version
tar -czf /out/uv-linux-x64.tar.gz -C / opt/harbor-runtime/uv

install_npm_bundle() {
  local name="$1"
  local spec="$2"
  local extra_flags="${3:-}"
  local test_bin="$4"
  echo "--- Packing $name ($spec) ---"
  local prefix="/opt/harbor-runtime/$name"
  mkdir -p "$prefix/bin"
  npm install --prefix "$prefix" --no-audit --no-fund $extra_flags "$spec"
  for b in "$prefix/node_modules/.bin/"*; do
    if [ -e "$b" ]; then ln -sf "$b" "$prefix/bin/$(basename "$b")"; fi
  done
  PATH="$prefix/bin:$PATH" "$test_bin" --version
  tar -czf "/out/${name}-linux-x64.tar.gz" -C / "opt/harbor-runtime/$name"
}

has_agent() {
  case " $BUNDLE_AGENTS " in
    *" $1 "*) return 0 ;;
    *) return 1 ;;
  esac
}

has_agent dyworker && install_npm_bundle dyworker /tmp/dyworker-cli.tgz "--legacy-peer-deps" dyw
has_agent dsh && install_npm_bundle dsh "@deepseek-ai/dsh@0.2.2-rc.5" "" dsh
has_agent pi && install_npm_bundle pi "@earendil-works/pi-coding-agent@latest" "" pi
has_agent codex && install_npm_bundle codex "@openai/codex@latest" "" codex
has_agent opencode && install_npm_bundle opencode "opencode-ai@latest" "" opencode

if has_agent claude; then
  echo "--- Packing claude-code ---"
  curl -fsSL https://downloads.claude.ai/claude-code-releases/bootstrap.sh | bash -s -- latest
  CLAUDE_REAL="$(readlink -f "$HOME/.local/bin/claude")"
  mkdir -p /opt/harbor-runtime/claude/bin
  cp -f "$CLAUDE_REAL" /opt/harbor-runtime/claude/bin/claude
  chmod 755 /opt/harbor-runtime/claude/bin/claude
  /opt/harbor-runtime/claude/bin/claude --version
  tar -czf /out/claude-linux-x64.tar.gz -C / opt/harbor-runtime/claude
fi

ls -lh /out
'
