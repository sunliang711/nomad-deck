export const VIM_MODE_STORAGE_KEY = 'nd_hcl_vim_mode';

export type VimModeState = 'normal' | 'insert' | 'visual' | 'visual-line' | 'visual-block' | 'replace';

export function loadVimPreference(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(VIM_MODE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveVimPreference(enabled: boolean): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(VIM_MODE_STORAGE_KEY, enabled ? '1' : '0');
    }
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

export function resolveVimMode(mode?: string, subMode?: string): VimModeState {
  if (mode === 'insert') return 'insert';
  if (mode === 'replace') return 'replace';
  if (mode === 'visual') {
    if (subMode === 'linewise') return 'visual-line';
    if (subMode === 'blockwise') return 'visual-block';
    return 'visual';
  }
  return 'normal';
}

export function vimModeBadgeMeta(mode: VimModeState): { label: string; tone: 'blue' | 'green' | 'amber' | 'red' } {
  switch (mode) {
    case 'insert':
      return { label: 'INSERT', tone: 'green' };
    case 'visual':
      return { label: 'VISUAL', tone: 'amber' };
    case 'visual-line':
      return { label: 'VISUAL LINE', tone: 'amber' };
    case 'visual-block':
      return { label: 'VISUAL BLOCK', tone: 'amber' };
    case 'replace':
      return { label: 'REPLACE', tone: 'red' };
    default:
      return { label: 'NORMAL', tone: 'blue' };
  }
}

export interface VimCheatGroup {
  titleZh: string;
  titleEn: string;
  items: { keys: string; descZh: string; descEn: string }[];
}

export const VIM_CHEATSHEET: VimCheatGroup[] = [
  {
    titleZh: '模式切换',
    titleEn: 'Modes',
    items: [
      { keys: 'i / I', descZh: '光标前 / 行首插入', descEn: 'Insert before cursor / line start' },
      { keys: 'a / A', descZh: '光标后 / 行尾追加', descEn: 'Append after cursor / line end' },
      { keys: 'o / O', descZh: '下方 / 上方新开一行', descEn: 'Open line below / above' },
      { keys: 'v / V / Ctrl-v', descZh: '字符 / 整行 / 列块可视选择', descEn: 'Char / line / block visual mode' },
      { keys: 'r / R', descZh: '替换单字符 / 连续替换', descEn: 'Replace char / replace mode' },
      { keys: 'Esc', descZh: '返回 Normal 模式', descEn: 'Return to Normal mode' },
    ],
  },
  {
    titleZh: '光标移动',
    titleEn: 'Motions',
    items: [
      { keys: 'h j k l', descZh: '左 / 下 / 上 / 右（支持数字倍增如 5j）', descEn: 'Left / down / up / right (with counts)' },
      { keys: 'w / b / e', descZh: '下词首 / 上词首 / 词尾（W B E 按空白）', descEn: 'Next word / prev word / word end' },
      { keys: '0 / ^ / $', descZh: '行首 / 首个非空字符 / 行尾', descEn: 'Line start / first non-blank / end' },
      { keys: 'gg / G / :行号', descZh: '文件首 / 文件尾 / 跳到指定行', descEn: 'Top / bottom / go to line' },
      { keys: '%', descZh: '在配对的 {} [] () 括号间跳转', descEn: 'Jump between matching {} [] ()' },
      { keys: 'f / t / ; / ,', descZh: '行内跳到字符 / 字符前 / 重复查找', descEn: 'Find / till char on line' },
      { keys: '{ / } / Ctrl-d / u', descZh: '段落跳转 / 向下或向上翻半页', descEn: 'Paragraph jump / half-page scroll' },
    ],
  },
  {
    titleZh: '编辑与文本对象',
    titleEn: 'Editing & Objects',
    items: [
      { keys: 'd / dd / dw / D', descZh: '删除（整行 / 单词 / 到行尾）', descEn: 'Delete (line / word / to EOL)' },
      { keys: 'c / cc / cw / C', descZh: '删除并直接进入插入模式', descEn: 'Change and enter Insert mode' },
      { keys: 'di" / ci{ / da[', descZh: '操作引号 / 花括号 / 方括号内文本', descEn: 'Operate inside/around quotes & brackets' },
      { keys: 'y / yy / p / P', descZh: '复制（整行）/ 粘贴到后方或前方', descEn: 'Yank (line) / paste after or before' },
      { keys: 'x / X / J / ~', descZh: '删字符 / 合并下行 / 切换大小写', descEn: 'Delete char / join line / toggle case' },
      { keys: 'u / Ctrl-r / .', descZh: '撤销 / 重做 / 重复上次修改', descEn: 'Undo / redo / repeat last change' },
      { keys: '>> / <<', descZh: '增加 / 减少缩进（Visual 可缩进多行）', descEn: 'Indent / dedent lines' },
    ],
  },
  {
    titleZh: '搜索与命令',
    titleEn: 'Search & Ex',
    items: [
      { keys: '/词 / ?词', descZh: '向下 / 向上正则搜索', descEn: 'Search forward / backward' },
      { keys: 'n / N', descZh: '下一个 / 上一个搜索匹配', descEn: 'Next / previous match' },
      { keys: '* / #', descZh: '搜索光标所在的当前词', descEn: 'Search word under cursor' },
      { keys: ':%s/旧/新/g', descZh: '全文批量替换', descEn: 'Replace across entire document' },
      { keys: ':noh', descZh: '清除搜索高亮', descEn: 'Clear search highlight' },
      { keys: ':w', descZh: '触发 HCL 配置校验', descEn: 'Trigger HCL validation' },
    ],
  },
];
