import assert from "node:assert/strict";
import test from "node:test";
import { positionAddTabMenu } from "../src/features/toolpanel/toolPanelMenuPosition.ts";

test("加号菜单贴齐加号，既不受标签数量影响也不跳到右边缘", () => {
  for (const [pane, anchor] of [[602, 115], [1383, 304], [1383, 907]]) {
    assert.deepEqual(positionAddTabMenu(pane, anchor), { width: 260, offset: 0 });
  }
});

test("水平空间不足时，菜单只向左避让必要距离并保留两侧内边距", () => {
  assert.deepEqual(positionAddTabMenu(602, 400), { width: 260, offset: -66 });
  assert.deepEqual(positionAddTabMenu(320, 100), { width: 260, offset: -48 });
  assert.deepEqual(positionAddTabMenu(180, 76), { width: 164, offset: -68 });
  assert.deepEqual(positionAddTabMenu(320, 2), { width: 260, offset: 6 });
});
