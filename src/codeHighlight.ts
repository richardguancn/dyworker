import hljs from "highlight.js/lib/common";

// 只高亮已知语言。返回值是高亮库转义后的 HTML，无法高亮时由调用方按纯文本渲染。
export function highlightCode(text: string, language?: string) {
  if (!language || !hljs.getLanguage(language)) return null;
  try {
    return hljs.highlight(text, { language, ignoreIllegals: true }).value;
  } catch {
    return null;
  }
}
