const ADD_TAB_MENU_WIDTH = 260;
const PANE_INSET = 8;

// 菜单默认贴着「+」的左沿。右边不够时只移动必要的距离，不越过面板边缘。
export function positionAddTabMenu(paneWidth: number, anchorOffset: number) {
  const width = Math.max(0, Math.min(ADD_TAB_MENU_WIDTH, paneWidth - 2 * PANE_INSET));
  const left = Math.max(PANE_INSET, Math.min(anchorOffset, paneWidth - PANE_INSET - width));
  return { width, offset: left - anchorOffset };
}
