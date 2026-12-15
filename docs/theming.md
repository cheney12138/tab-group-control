# 新主题开工检查表

加新主题时按此表逐项勾(契约原文见 `docs/adr/0003-theming-protocol.md`)。
已落地: linear(默认) / ink(水墨) / sky(蓝天颗粒)。
样式表统一存放于 `styles/`（`styles/tokens.css` 放度量基座、`styles/base.css` / `styles/panels.css` / `styles/reduced-motion.css` 放基础与面板结构、各主题声明收在 `styles/themes/{linear,ink,sky}.css`）。

## 必做(强制义务)

- [ ] **挑主题名**(短 kebab,如 `ink`),声明 `color-scheme`(亮/亮暗双 facet——暗色变体务必做 `data-theme` 内部 media 分支,不开新主题名;固定亮色主题如 ink/sky 声明 `light` 即可)
- [ ] **全量视觉系统 token 赋值**:`--bg --surface --fill --fill-2 --text --text-2 --text-3 --placeholder --border-subtle --hairline --border-strong --header-line --hover --accent --accent-hi --on-accent --knob-bg --tint --tint-2 --ring --active-bg --active-shadow --multi-active-bg --danger --danger-solid --danger-bg --amber --seg-active --seg-shadow --header-bg --header-hover --pop-bg --shadow-pop --dot-ring --btn-2 --media-btn-bg --media-btn-shadow --push-shadow --search-bg --search-bg-focus --plate-bg --scrollbar --scrollbar-hover --tag-*-c/--tag-*-bg(5 组) --sleep-c --card-shadow --card-shadow-hover`
- [ ] **5 个 accent 变体值**(变体仍须全量定义 —— 契约要求; 但按现行产品策略**只有 linear 在设置页暴露可选项**, 其余主题在 `src/core/colors.js` 的 `THEME_ASSETS.<name>.fixedAccent`（ADR-0003 Q6）里锁一个设计色并由 `settings.js` 隐藏整行):`[data-accent="blue|cyan|green|orange|rose"]` 下各自的 `--accent/--accent-hi`(及暗色 facet 的对应值)
- [ ] **9 色 Chrome 组色映射**:`grey blue red yellow green pink purple cyan orange` 各配一个主题内色号,加进 `src/core/colors.js`
- [ ] **THEME_ASSETS 加一行**:`<name>: { groupColors, fixedAccent?, ...视觉资产开关 }`,JS 侧即自动接管,不许加 `dataset.theme ===` 比较
- [ ] **设置页主题下拉加 option**(`optTheme`)
- [ ] **固定亮色主题**:若该主题不跟随系统深色,须把自己加进顶部 `@media (prefers-color-scheme: dark)` 图标反色规则的 `:not([data-theme="..."])` 排除链(否则系统深色下彩色 PNG 图标会被反色)

## 可做(主题资产,须块级注释说明动机 + 在此处登记)

默认可覆盖装饰类属性(颜色/字体/背景/边框/遮罩),禁动布局骨架;动骨架的算特例资产,登记于此:

共享纹理资产(基座 `:root` 中的非度量项, 需在此登记): `--grain` —— 主题无关的中立灰胶片噪点, sky/ink 共用; 放基座单点定义, 删任一主题都不影响其他(不构成"白嫖")。铺法按底色亮度定: 中深底(sky 天空带)用 `background-blend-mode: overlay` 直接叠在天色上; 亮底(ink 纸)用 `mix-blend-mode: hard-light`(亮端增益≈1, 不压暗); pure multiply 只适合本就想要变深的场景。
  **强度上限看载体是否扁平**: 中深底叠加渐变(sky 天空带)可以到 std≈12, 因为明暗都落在中间调、读作质感; **扁平纯色亮面(sky 云面 / ink 纸面)上限只有 std≈3**, 超了就成污渍 —— 亮面上颗粒没有层次可融合, 深色侧的斑点直接被读成脏。

| 资产 | 主题 | 位置 | 为什么需要动骨架 |
|---|---|---|---|
| 晕染墨团计数角标 | ink | `colors.js buildInkBleedSvg` + `.group-count::before` | 墨团需超出徽标本体的溢出画布 |
| 归档卡左侧「晕染点」 | ink / sky | `THEME_ASSETS.<name>.blotSvg` + `.archive-dot::before` | 主题自备的溢出色斑要超出 7px 圆点本体的画布(ink 点放大到 14px，sky 为 12px);渲染分支由资产表 `blotSvg` 驱动,非主题判断。ink=墨点(`buildInkBleedSvg`: 圆晕 + 墨滴, multiply), sky=云朵群(`buildSkyBleedSvg`: 五瓣积云 + 逐瓣高光 + 顶亮/底影体积 + 柔霾);未备 `blotSvg` 的主题(linear)保持纯色圆点 |
| 笔锋渐隐分组竖线 | ink | `.group-dot` mask-image | 笔锋渐隐靠 mask 裁切 |
| 媒体蒙层整行宣纸羽化 | ink | `.tab-item.has-media .media-overlay` | linear 是中央浮钮,水墨是整行右起蒙层,定位模型不同 |
| 顶部 Tab 滑块挑出 | ink | `tabSliderExtra`(dom.js) | 两端挑出文字营造舒展留白 |
| 搜索框毛笔长横 | ink | `.search-ink-stroke` SVG | 主题独有装饰件,linear 无对应物 |
| 天空顶栏带(渐变+颗粒+反白) | sky | `.search-plate` 背景 + `.view-tab`/`.view-tabs .tab-slider` 反白 | 顶栏要读成「天空」,文字/图标须在天空层局部反白;这是与其他主题的骨架级分野,不是配色差异 |
| 天空自溶(色层 mask) | sky | `.search-plate`(透明底 + `padding-bottom:34px` 天际线余量) / `::before`(颗粒+柔光+渐变, 自身 mask 溶底) | 只有独立元素能单独上 mask(直接 mask 容器会把搜索框/Tab 一起淡掉);天空要在**没有分割线**的前提下溶进云里 |
| 列表上提(收留白不收云) | sky | `#results { margin-top: -18px }` | 天际线留白要收, 但云层厚度不能减 —— 只能把列表拽进天空尾部; `.group-header` 为 `position: relative; z-index: 2`（非 sticky）, 而天空底部已被 mask 成全透明, 不遮内容 |
| 胶片噪点(共享 `--grain`) | ink | `body::before`(hard-light 0.22) | 纸底很亮, overlay/multiply 在亮端增益极低(overlay 在 0.92 底上仅 0.16), 颗粒几乎看不出; hard-light 亮底增益≈1, 低不透明度即可出颗粒且不压暗。**强度上限 std≈3**: hard-light 在亮底只往暗侧发力(暗侧增益 2*base≈1.8, 亮侧仅 0.16), 出的是深色暗斑; ink 的纸是一整片扁平暖白, 没有明暗层次可以融合暗斑, 超限直读成"脏"。实测 0.5→std 6.8(脏) / 0.35→4.8(偏脏) / 0.22→3.0(采用)。**原 3px 纸纹点阵已删** —— 规则点阵会把细颗粒藏掉, 两层叠一起读成布纹 |
| 手绘云缘分隔线 | sky | `.group-header::before` | linear 是 1px 两端渐隐直线,本主题是 2px 圆头手绘曲线,高度 +1px(绝对定位,不动布局) |
| 胶片颗粒底纹 | sky | `body::before`(feTurbulence + overlay) | 颗粒是本主题签名资产;ink 已有 `body::before` 纹理先例 |

| 快捷键键帽 `.kbd`(帮助卡速查表) | linear / ink / sky | `.kbd` 基座 + 各主题块 | 2026-10-14 用户口径:"这部分字体有点丑"。病根是一张小卡里挤了**三种字体**(宋体标题 + 无衬线正文 + 加粗等宽键位), 且键位只是粗字、没有形状, 整列读成一堵字墙。现在键位统一套 `.kbd`、正文降到常规字重, **每套主题给它自己的形状与字面**: linear = 方角(6px)浅灰底 + 等宽键帽; sky = 全圆角药丸(它的圆语言) + 等宽/宋体兜底; ink = **不用键帽**, 键位改宋体(墨纸上的一块等宽灰底键帽是"外来件"), 行间给一条极淡的分隔线像账本。正文在 ink 下仍留信息层(无衬线, 保证小字号可读) —— 这是对"宋体只上气质层"的一处**有意例外**, 理由写在 `styles/` 对应注释里 |

## 新增共享组件时的反向义务(每套主题都要出样式)

加一个新的共享 UI 组件(右键菜单、浮层、提示条……)时,**每套已落地主题都必须给出符合自身视觉语言的样式,禁止只留一套通用样式充当全部主题**。组件只准消费系统 token(`--pop-bg`/`--shadow-pop`/`--hairline`/`--text`…)拿到“能看”的默认态,但“像这个主题”必须由各主题自己的命名空间补足:

- linear: 发丝线 + 极淡浮层阴影
- ink: 宣纸底 + 墨线分隔
- sky: 云白面板 + 蓝调边 + 胶片颗粒(与云面同一套纹理纪律,不得用纯白/中性白)

通用样式不是“省事”,是把新组件排除在主题体系之外 —— 用户会立刻看出这块面板不属于当前主题。

其中**危险语义**必须走各主题自己的 `--danger` 系 token(如右键菜单里"关闭全部"那一项):硬编码一个红会在 ink 的宣纸上、sky 的云白上同时突兀 —— 红不只要"看得见",还要是**这套主题的红**。

### sky 设计纪律(改这个主题前先读)

sky 的色值全部由参考图(蓝天+白云+白线稿+重颗粒,2432×1018)逐像素取样得到,不是凭印象调的:

1. **双色纪律** —— 全图只有天蓝与云白两个色相。禁止出现第二个彩色面;彩色只准以组色点/强调色/状态标签的小面积出现。
2. **天空带明度纪律** —— `#2B50A5`(深端)~ `#688AD3`(浅端)。更深会读成「夜晚」,更浅会与云白撞失去层次。
3. **颗粒纪律** —— 颗粒是签名: 噪点作为 `.search-plate::before` 的**首层背景**用 `background-blend-mode: overlay` 叠在天色上(没有 opacity 乘法器, 强度由 `feComponentTransfer` 的 slope 标定);文字所在云面的全局 `body::before` 只能是 multiply `opacity 0.16`。禁止用 `filter: blur()` / 发光替代颗粒。
4. **云白纪律** —— 云面一律蓝调白(`#E4EAF7` / `#F2F5FC`,B 通道最高);禁中性白、禁纯白。
5. **纯白纪律** —— `#FFFFFF` 只给线稿与天空层上的文字/图标;云面与正文禁用纯白。
6. **线稿纪律** —— 装饰线 1–2px、圆头(`stroke-linecap: round`)、允许曲率不完美;禁直线硬边与工业等宽硬角。
7. **留白纪律** —— 不叠纹理图案(区别于 ink 宣纸肌理)、不给云面加边框盒,层级只用极淡蓝调阴影。
8. **反简笔纪律** —— 云/光等自然元素一律「大尺度 + 不对称 + 模糊化开」;禁止任何等距重复的几何小图形(小扇贝、小圆点边框、等宽波浪)当装饰 —— 那是简笔画,不是天气。云只准出现在天空带,不准下到列表。
9. **自溶纪律(最重要的过渡规则)** —— 天空与云的交界**只准由天空层自己 mask 溶解**(`.search-plate::before` 上“上实下虚 + 湍流破形”的 mask),**禁止“先铺蓝、再在上面盖一层白云形状”** —— 后者不管形状多柔,都会留下那道云团的边 = 用户眼里的“底线”。判定方法: 把截面灰度曲线画出来, 只要中间出现一个“平台/拐点”(而不是单调下降), 就是盖子不是溶解。
   - **mask 的 shape 必须外扩到 viewBox 之外**(`x`/`y` 取负、`width`/`height` 超出): mask 会铺满元素, 若 shape 边缘与元素边缘重合, 湍流位移会把 shape 的**四条边**全抖出缺口, 顶部/左右于是漏出容器底色(实测踩坑: 天空像被咬了一圈, 只剩底部该有的不规则)。外扩后可视区四边都落在 shape 内部, 只有底部那条渐变边界被破形。
   - **透明端要比元素底边高出 ≥ 位移量**(本例 viewBox 160 高、`scale=20`, 透明端放在 140): 否则被位移顶上来的蓝色会在元素底边被硬裁成一条直线。

结构约定: **天空只给顶栏这一条带,页面/列表/设置面板都是云**。`--bg` 是云层底 —— 直接把 `--bg` 刷成天空蓝会让设置面板与列表文字(深蓝墨)全部失效,天空只能由 `.search-plate` 资产局部承载。

## 禁止

- 组件层(主题块之外)写死色值 / 出现主题判断
- 覆盖层里 `!important` 压别的覆盖(只准压基础层)
- 向 `:root` 共享基座加视觉 token(基座只放度量)
- 禁用公共交互层(**两件, 统一精密阻尼 feel**):
  1. `.tab-item.active` 的精密表面抬升(主题自备 `--active-bg` / `--active-shadow`；linear/sky 带内置 2px 左侧 `--accent` 锚标，ink 为纯水墨无框淡墨晕染并去左竖条，全主题均无越界 `scale` 膨胀) —— 选中行首帧即到位，入场仅做纯透明度显现；键盘 `↑`/`↓` 切换时由 `#results` 内 `.active-cursor` 跟随滑行（155–220ms `--ease-out`），落位同帧无缝交还给目标行（`reduced-motion` 下跳过）。
  2. **精密阻尼点按反馈**: 全站统一单一阻尼曲线 `--ease-out: cubic-bezier(0.22, 1, 0.36, 1)`。`:active` 瞬时微压明度避免 1x 屏静态小数缩放细线；松开由 `main.js` 委派 click 挂 `.tapped` 播一次无过冲 `@keyframes tap-bounce`(1 → 0.97 → 1, 160ms，使用 `scale` 独立属性不与 `transform` 打架；`prefers-reduced-motion` 下跳过)。`.tab-item` 与 `.group-header` 仍不参与点按缩放。
