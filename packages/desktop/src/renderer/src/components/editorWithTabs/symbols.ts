export const shortcuts = {
  emoji: [...'😀😂😊😍🤔😅😭😎👍👏🙏🎉🔥💡🚀📌'],
  marks: [...'✓✔✗✘☐☑☒★☆●○◆◇※©®'],
  arrows: [...'←↑→↓↔↕↖↗↘↙⇒⇔⇐↩↪➜'],
  math: [...'±×÷≈≠≤≥∞√∑∏π∆∈∩∪']
}

export type Category = keyof typeof shortcuts

export const symbolSets: Record<Exclude<Category, 'emoji'>, string[][]> = {
  marks: [
    ['✓✔√', '对勾 打勾 正确 完成 check tick'],
    ['✗✘✕✖', '叉号 错误 取消 cross wrong'],
    ['☐☑☒▢', '复选框 勾选 方框 checkbox ballot'],
    ['★☆✩✪✫✬✭✮✯✰✦✧✶✷✸✹✺✵', '星 星星 收藏 star'],
    ['●○◉◎◌◍◐◑◒◓◔◕◯⊙◦•', '圆形 圆点 circle bullet'],
    ['■□▪▫▣▤▥▦▧▨▩◼◻▰▱', '方块 正方形 square'],
    ['◆◇◈◊♦♢', '菱形 方片 diamond'],
    ['▲△▶▷▼▽◀◁▴▵▸▹▾▿◂◃', '三角形 播放 triangle play'],
    ['※⁂†‡‣⁃¶§№', '注释 段落 编号 reference section number'],
    ['©', '版权 copyright'], ['®', '注册商标 registered'], ['™', '商标 trademark'],
    ['¥￥€£¢₩₹₽₿฿₫¤', '货币 人民币 欧元 英镑 currency money'],
    ['♥♡❤❥❣', '爱心 喜欢 heart love'], ['♠♤♣♧', '黑桃 梅花 扑克 cards'],
    ['♪♫♬♩♭♮♯', '音乐 音符 music note'], ['☎☏✆', '电话 phone'],
    ['✉✎✐✂✄✍', '信封 邮件 铅笔 剪刀 文具 mail pencil scissors'],
    ['⌘⌥⇧⌃⌫⌦⏎⎋⇥␣', '键盘 快捷键 回车 keyboard command option shift enter'],
    ['①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳⓪❶❷❸❹❺❻❼❽❾❿', '带圈数字 序号 circled number'],
    ['ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫⅰⅱⅲⅳⅴⅵⅶⅷⅸⅹ', '罗马数字 roman numeral'],
    ['─│┌┐└┘├┤┬┴┼━┃┏┓┗┛┣┫┳┻╋╭╮╰╯═║╔╗╚╝╠╣╦╩╬', '制表符 边框 线条 box drawing'],
    ['░▒▓█▀▄▌▐▁▂▃▅▆▇', '进度条 色块 block progress']
  ],
  arrows: [
    ['←⇐⇠⇦⟵⟸↤↞↢↼↽⇇⇚⬅', '向左 左箭头 left'],
    ['→⇒➜➝➞➟➠➡➢➣➤➥➦➧➨➩➪➫➬➭➮➯➱➲➳➵➸➺➻➼➽➾⇢⇨⟶⟹↦↠↣⇀⇁⇉⇛⇝', '向右 右箭头 right'],
    ['↑⇑⇡⇧↟⇈⬆', '向上 上箭头 up'], ['↓⇓⇣⇩↡⇊⬇', '向下 下箭头 down'],
    ['↔⇔⟷⟺⇄⇆⇌⇋⇆', '双向 左右 等价 bidirectional horizontal'],
    ['↕⇕⇅⇵', '双向 上下 vertical'],
    ['↖↗↘↙⇖⇗⇘⇙⬈⬉⬊⬋', '斜向 diagonal'],
    ['↩↪↵↲↳↰↱⤴⤵', '转弯 返回 换行 return turn'],
    ['↶↷↺↻⟳⟲⤺⤻', '刷新 循环 旋转 rotate refresh']
  ],
  math: [
    ['±∓', '正负 加减 plus minus'], ['×∙⋅⨯', '乘号 multiply times'], ['÷∕', '除号 divide'],
    ['≈≃≅≒≌∼', '约等于 近似 approximate'], ['≠≢', '不等于 not equal'],
    ['≤≦≪≲', '小于等于 less equal'], ['≥≧≫≳', '大于等于 greater equal'],
    ['∞', '无穷大 无限 infinity'], ['√∛∜', '根号 平方根 立方根 square root'],
    ['∑Σ', '求和 西格玛 sum sigma'], ['∏∐', '连乘 product'],
    ['πΠ', '圆周率 派 pi'], ['∆Δδ', '差分 德尔塔 delta'],
    ['∈∉∋∌', '属于 元素 element'], ['∩∪⊂⊃⊄⊅⊆⊇⊊⊋∅∖', '集合 交集 并集 子集 空集 set union intersection'],
    ['∫∬∭∮∯∰', '积分 integral'], ['∂∇′″‴', '偏导 导数 微分 derivative'],
    ['∀∃∄¬∧∨⊕⊗⊥⊤⊢⊨∴∵', '逻辑 存在 任意 因为 所以 logic therefore because'],
    ['∠∟∡∥∦⊥°', '几何 角度 平行 垂直 angle degree parallel'],
    ['≡∝∶∷‰‱', '恒等 比例 千分比 ratio proportional'],
    ['αβγδεζηθικλμνξοπρςστυφχψωΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩ', '希腊字母 greek'],
    ['ℕℤℚℝℂℙ', '数集 实数 整数 复数 numbers'],
    ['½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞', '分数 fraction'],
    ['⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿ', '上标 平方 立方 superscript'],
    ['₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎', '下标 subscript']
  ]
}
