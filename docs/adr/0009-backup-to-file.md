# 配置备份:把规则落成磁盘上的一个文件

规则与设置都住在 `chrome.storage.local`。**那个库是按扩展 id 隔离、卸载时连库一起删的**,所以"卸载/重装插件之后规则全没了"不是 bug,是它的默认行为。本决定给出唯一能活过卸载的载体:**下载目录里的一份 JSON**,并在设置页开一个「文件位置」的口子,点一下在访达里选中它。

## 病例(2026-10-08):"重装之后规则全没了"

用户的直觉是"没落盘吧?是不是写在插件目录里跟着一起被删了"。查下来的事实是:**落盘了,但落在 Chrome 自己的扩展存储里** ——

```
~/Library/Application Support/Google/Chrome/Default/Local Extension Settings/<扩展id>/
```

插件目录对扩展**只读**:Chrome 没有任何 API 能让扩展往自己目录里写文件,所以"跟着卸载被删"这个猜测不成立,真正发生的是**Chrome 把上面那个 `<扩展id>/` 整个删掉**。

用探针扩展实测过一轮(装 → 写三个区 → 卸载 → 重装):

| 存储区 | 卸载后 |
|---|---|
| `chrome.storage.local` | **清空** |
| `chrome.storage.sync` | **清空** —— 所以"挪到 sync 就安全了"是条不成立的路 |
| `localStorage`(扩展 origin) | **清空** |

还有一个更阴的机制:**扩展 id = 目录路径的哈希**(`sha256(真实路径)` 前 16 字节映射到 `a-p`;`/tmp` 是软链要先解析成 `/private/tmp`,这点对着探针实测的 id 反推验证过)。于是**换个文件夹 Load unpacked、或者换台电脑,就是另一个 id、另一个空库** —— 表现出来一模一样是"规则全没了",其实数据还在原抽屉里。

⇒ 结论:**唯一能活过"卸载 / 清 profile / 换机器"的载体,是磁盘上一个普通文件。**

## 决定

### 落点与格式

- 文件:`~/Downloads/tab_group_rule_bak.json`(名字是用户指定的),固定文件名 + `conflictAction: 'overwrite'`。
  选它是因为**同名原地覆盖**:不会堆出 `backup (1).json`,也不必每次弹保存框(实测:文档里用 `data:` URL 就能触发下载,无手势要求)。
- 格式:`{ format: "tgs-backup", version: 1, app, exportedAt, counts, data: { local, prefs } }`。
  `counts` 是冗余的,只为"人肉打开文件时一眼看出这份备份里有多少东西"。
- 内容 = **用户配出来的东西**,两份来源都要收:
  | 来源 | 键 |
  |---|---|
  | `chrome.storage.local` | `groupRules` / `autoGroupEnabled` / `othersGroupEnabled` / `forceMotionEnabled` |
  | `localStorage` | `tgs-theme` / `tgs-accent` / `tgs-accent-linear` / `tgs-deletekey` / `tgs-showurl` / `tgs-force-motion` / `tgs-collapsed` / `tgs-view` |
- **刻意不收**(每条都有理由,不是漏):
  | 键 | 为什么不收 |
  |---|---|
  | `archivedGroups` | 归档卡是"拍一下就关掉整组标签"的暂存车票,ADR-0001/CONTEXT 定的口径就是仅存本机、卸载即焚。它不是配置。**要改这条得先改文档** |
  | `manualTabIds` | tabId 一重启浏览器就失效,存下来没有意义 |
  | `hasArchiveUnread` / `groupRulesInit` | 运行时标记 |
  | `autoBackupEnabled` / `backupState` | 备份自己的元数据,恢复时不该被旧机器覆盖 |

### 写在弹窗侧,不写进 background

备份内容一半在 `chrome.storage.local`、一半在 `localStorage`(settings.js 靠它做首帧同步镜像)。而 **service worker 里没有 `localStorage`** —— 只有文档侧(弹窗)能同时读到两边。好在"用户能改的配置都是从弹窗改的",触发点于是收成两处就够:**面板打开时** + **面板关掉时**(`pagehide`),外加开面板期间 `chrome.storage.onChanged` 即时落。

**代价如实记下**:只改外观(主题/突出色)又当场卸载,那一次会漏 —— 下次开面板补上(丢的也只是外观偏好,不是规则)。

### 免打扰的三道闸

1. **内容指纹**:只比对 `data` 部分(djb2),一致就不写 —— 面板每次打开都会走到这里,不加闸就是"每开一次弹窗写一个文件"。
2. **防抖**:开面板期间改配置延迟 1.2s 落一次。
3. **只留最新一条下载记录**:否则每改一次规则,下载列表里就多一行同名记录。

## 病例二(2026-10-08):一把删不掉, 而且它不出声

第 3 道闸原本是 `erase({ id: [a, b] })` 一把删。文档说 `id` 可以给数组,**运行时却只接受单个整数**:

```
Error in invocation of downloads.erase(...): Error at property 'id':
Invalid type: expected integer, found array.
```

坏在它被外面的 `catch` 吞了 —— 表现成"清理悄悄失效"(下载列表越堆越多),没有任何动静。现在逐个 id 删。
**教训:这种"失败也不出声"的清理逻辑,必须有测试盯着结果**(测试 ③ 里那条"只留最新一条"就是为它写的)。

另外用的是 `erase` 而不是 `removeFile`:`erase` 只摘历史记录,**不动磁盘上的文件** —— 这点单独实测过(同名写两次 → 删掉前一条 → 文件还在,内容是第二次的),否则"清理下载记录"会把备份本身删掉。

## 病例三(2026-10-08):装了下载管理器,文件名被抢走

**症状**:用户每次 `⌘E` 唤起面板,下载目录就多一个 `下载.json` / `下载 (1).json` / `下载 (2).json`……

查的顺序(每一步都是实测,不是推断):

1. **文件内容是我们的**(`format: tgs-backup`,18 组 / 47 域名)⇒ 确实是备份写出来的,不是别的东西在下载。
2. **Chrome 的下载历史**(拷一份 `History` 库读 `downloads` 表):那一条 `state=1`(完成)、目标路径就是
   `~/Downloads/下载 (2).json` ⇒ **是 Chrome 自己写的**这个文件,不是外部 App 落盘的。
3. **用户的下载偏好是默认值**(`Preferences` 里没有 `download.*`、没有 `prompt_for_download`)⇒ 排除"另存为对话框"一类解释。
4. **用户的 `Secure Preferences` 里有 NeatDownloadManager**(`cpcifbdmkopohnofedkjghjiclmhdah`,带 `downloads` + `webRequest` + `<all_urls>`)。
5. **直接读它的源码**(`Extensions/<id>/1.9.92_0/bg.js`)—— 关键两行:

   ```js
   chrome.downloads.cancel(a.id), chrome.downloads.erase({ id: a.id })   // onCreated: 取消 + 抹掉记录
   b.fileName = b.K || b.l || ""                                        // 名字只认 Content-Disposition / URL 末段
   ```

   它把每一次下载都取消掉、抹掉记录,然后**按 URL 自己重下一遍**;而重下的那一次**没有 filename**
   —— `data:` URL 既没有 Content-Disposition 也没有路径末段。于是 Chrome 用本地化的兜底名
   「下载」+ MIME 后缀 `.json`,并且 `conflictAction: 'overwrite'` 也一起丢了 ⇒ 每备份一次堆一个 `(1)/(2)`。
6. **本地复现**:写一个"复刻 NeatDM 行为"的假拦截者(只做 cancel + erase + 重下不带文件名),
   与 Chrome 155 一起跑 ⇒ 得到一模一样的 `下载.json`。同一个 Chrome 版本、干净环境 ⇒ 文件名正确。
   (顺带确认:这**不是** Chrome 版本行为变化 —— 用和用户同版本的 155 在干净环境里是对的。)

**修法(两层,都不重写下载管线)**:

| 层的 | 文件 | 做什么 |
|---|---|---|
| 抢回名字 | `background.js` 的 `onDeterminingFilename` | 只对"URL 是我们的备份载荷"那一条 `suggest({filename, conflictAction:'overwrite'})` —— 这样**不管是谁发起**的那次落盘,名字与覆盖语义都在。别人的下载**不调 suggest()**,不干扰下载管理器自己的命名 |
| 认准记录 | `features/backup.js` 的 `settleOwnItem` / `ownDownloadItems` | 被接管时真正落盘的是**另一条 id**。所以写完等一小会儿反查"最新的同名记录",用它去清理旧记录、去指向「文件位置」;`revealBackupFile` 每次现查,不迷信存下来的 id |

抢回名字这件事必须在**下载那一刻**做(所以放 `background.js`,它在下载事件上);而"哪条记录才算数"
是弹窗侧的账(所以放 `backup.js`)。文件名常量因此在两个文件里各有一份 —— **用测试钉住两者必须相等**。

**教训**:下载管线不是扩展的地盘 —— 任何装了下载管理器的用户,`filename` / `conflictAction` 都可能
被第三方改写或丢弃。所以别把"文件名对不对"当成理所当然,也别试图跟下载管理器抢控制权(只对自己那条表态)。
更不能像最初那样,把"清理旧记录"这种**失败也不出声**的逻辑写成一把 `erase({id:[...]})`(见病例二)。

## 什么时候会写(没有定时器)

| 时机 | 说明 |
|---|---|
| **面板打开** | 每次都走一遍, 但先对内容指纹 —— 一致就一个字节都不写 |
| **配置变更** | `groupRules` / `autoGroupEnabled` / `othersGroupEnabled` / `forceMotionEnabled` 任一变化 ⇒ 防抖 1.2s 后写一次 |
| **面板关闭** | `pagehide` 再兜一次(异步不保证送达, 但下一次开面板会补) |
| 手动 | 设置页「立即备份」 |
| **手动** | 「更改位置…」「用回默认」也会立刻写一份到新位置 |

**不是定时的** —— 没有"每 N 分钟备份一次"这种东西。刻意如此:内容没变就没有理由写盘。
唯一的空档是**外观类偏好**(主题/突出色等住 `localStorage`, 不走 `chrome.storage.onChanged`),
要等下次开/关面板才会落 —— 丢的也只是外观, 不是规则(理由见文件头)。

## 备份位置: 系统下载目录, 可选一个相对子文件夹

- **默认**:系统下载目录根。`chrome.downloads.download` 的 `filename` 是**相对名**, 由 Chrome 落到
  "下载" —— macOS 是 `~/Downloads/…`, Windows 是 `C:\Users\<你>\Downloads\…`。**一个相对名覆盖两端**,
  不需要扩展判平台。
- **可选**:设置页「备份位置」直接填一个**下载目录下的相对子文件夹**, 如 `TGS` 或 `TGS/自动备份`
  (最多三层)。Chrome 会自动把目录建出来(实测确认: 填 `TGS-probe/自动备份/…` 会真的生成嵌套目录)。
  留空 = 下载目录根。
- **只能落在下载目录之内, 挑不到别处** —— 这是刻意的取舍, 理由见下面的病例五: 想挑任意路径就得用
  File System Access, 而它的写权限**留不住**, 用户会被反复弹授权框。相对子文件夹这条路**不需要任何权限**。
- **"选"和"填"都给**:「选择…」走系统原生的文件夹对话框(`showDirectoryPicker({startIn:'downloads'})`),
  但**只取那个文件夹的名字** —— 备份始终落在"下载/<这个名字>/"。为什么不干脆记住那个文件夹:
  那要靠 File System Access 的句柄, 而写权限只活在当前文档里(病例五), 每次备份都得重新授权。
  只取名字这条路**不碰任何权限**。
  **选完先弹一条确认条, 把真正会落到的完整路径写清楚, 点「用这个位置」才生效** —— 因为若选了"下载"
  以外的文件夹, 名字会被搬到"下载"下; **绝不静默搬运**(那张确认条存在的全部理由就是这个)。
  直接选中"下载"本身 ⇒ 认成根目录(名字随系统语言变, 按常见叫法认)。
- **没有"选择"按钮——不是漏了, 是那条路走不通**(2026-10-09 病例六, 用户实测):
  先做成 `showDirectoryPicker`, 用户一试: 选**家目录**被拒("无法打开此文件夹 —— 因为其中含有系统文件"),
  选**文档**被拒, **连"下载"本身也被拒**。Chrome 的文件夹选择器把家目录/文稿/下载这类用户标准目录
  整个列进黑名单(它们"太宽"), 只允许选"下载"**里面**的子文件夹 —— 而第一次配置时那个子文件夹还不存在,
  于是这个按钮在真实场景里**根本走不通**。
  另外"选到受保护的位置"与"用户自己点取消"**都表现为同一个 `AbortError`, 代码分不出来**, 连提示都给不准。
  ⇒ 撤掉选择器, 位置用输入框填; 旁边给一个**「打开目录」**(`chrome.downloads.showDefaultFolder()`)让用户
  自己看清/新建那个子文件夹, 再填名字。行内 ⓘ 把"为什么只能填"讲清楚(浏览器不给扩展写到别处的长期权限)。
  ⚠️ 这个 ⓘ 一开始复用规则头那个 `.hint-icon`(靠 `:hover` / `:focus-visible` 弹气泡), 用户点它
  **什么都不发生**。实测两点, 记在这儿免得再踩:
  ① **鼠标点击不匹配 `:focus-visible`** —— 那条只在键盘聚焦时生效(点完 `:focus=true`、
     `:focus-visible=false`), 所以"点一下看说明"这个动作它天生不响应;
  ② 更根本的是气泡 `position:absolute` 挂在行下方, 而这一行在**弹窗底部**: 实测气泡 `y=520`、高 167,
     底边 687 越过了弹窗(520 高), 又被 `.sbox` 的 `overflow:hidden` 剪掉 ⇒ 怎么触发都看不见。
  改成**点一下在同位置展开一行说明**(内容在**流内**, 不会被裁也不会跑出屏幕), Esc 收起。
  另: 同一轮发现 `.sinput` 的基座样式在前几次改写里被误删(输入框因此"看着像纯文本"), 已补回。
  **教训**: 挑路径这件事在扩展里没有"既能选、又不用反复授权、还能自动写"的第三条路。

- 校验:绝对路径(`/…`、`C:\…`、`~`)明确**拒绝**而不是悄悄改成相对路径(用户写绝对路径时想的就是绝对路径,
  静默改写会让他以为设置生效了);`..`、`< > : " | ? *` 一律拒绝。

### 下载记录里的「已删除」是什么意思

默认模式反复用同一个相对名覆盖同一个文件, Chrome 每次会新建一条下载记录, 我们随即把旧记录 `erase`
掉(只留最新一条, 免得下载页越堆越多)。于是当你把那个文件挪走或删掉(比如清理下载目录), Chrome 会在
下载页里把对应记录标成**「已删除」** —— 它标的是"这条记录指向的文件不在了", **不是"备份丢了"**。
实测对照: 同一列表里一个被清理过的 CSV 也显示「已删除」, 而它的文件确实已不在下载目录; 备份文件本身
(`counts` 是当时的 18 组 / 47 域名)则在原处、时间戳比那条记录更新。
嫌这些记录碍眼就切到自选位置 —— 那条路一条下载记录都不产生。

## 背景: 为什么浏览器不给扩展"写到别处"的长期权限

常被问的一句:"自己挑个路径、之后就别问了, 为什么不行?" —— 因为**授权是文档级的, 不是安装级的**:

- 在选择框里点"允许"时, Chrome 记的是「`chrome-extension://<本扩展>` 这**一个文档**可以写**这个句柄**」。
  文档一关(弹窗每次用完就关), 授权即失效。偏好里的 `file_system_access_chooser_data` 就是这条记录。
- Chrome 另有一份**持久授权**名单(`file_system_access_extended_permission`), 进了那份才能跨会话免问。
  它只发给满足"用户常访问/有参与度"这类条件的**网页站点**, 扩展 origin 不在评估范围内 ——
  本机上那份名单是空的, 就是这条(实测)。
- `*_restore_permission` 同样是空的: 也没有"下次自动恢复"的余地。

**为什么要这么设计**(三条安全账):

1. **扩展的权限是安装时一次性批量授予的**。用户在 `chrome://extensions` 点过"添加"之后就不会再被问,
   所以能进这份清单的权限必须**收敛、可预期**。"长期写磁盘任意位置"会在这个时刻被永久授予 ——
   之后扩展可以静默往家目录、文稿、`~/.ssh` 里写东西, 没有任何浏览器会把这种权限放进批量授予清单。
2. **File System Access 的模型是"每个句柄、每次看得见的确认"**: 选择框是唯一入口, 逐句柄授权、
   随时可撤、并被偏好里那几份名单审计。它**故意**不提供"确认一次、永久通行"。
3. **弹窗是短命文档**(100ms 量级), 而网页标签页能待很久 —— 同一个授权在网页里能撑一整段浏览,
   在弹窗里撑不住。这是**宿主形态与授权形态不匹配**, 不是可以绕过的 bug。

**那"下载"目录为什么是例外**: `chrome.downloads` 给的是**极窄**的写能力 —— 只能写"下载"**里面**、
相对路径、每次落盘都进下载历史(看得见谁下的、下到哪)。它不给句柄、不给路径自由, 所以 Chrome
认为**不必每次问**。一句话: **可写范围与免打扰, 只能二选一。**

**真想写到别处, 只剩三条路, 都不合适**:

| 路 | 代价 |
|---|---|
| `saveAs: true`(每次弹保存框) | 人得在场 —— 自动备份就废了 |
| 原生消息(native messaging) | 要单独装一个本机程序 + 宿主清单(注册表/plist), 为一份备份不值得 |
| ~~Chrome Apps 的 `chrome.fileSystem.retainEntry`~~ | 那才是"一次授权、永久访问"的 API, 但只对 Chrome Apps 开放, 而 Chrome Apps 已停用 |

## 病例五(2026-10-09):"自选位置"这条路本身走不通 —— 权限留不住

病例四给出"写不成就不写 + 标红提醒"。用户按提示点了「重新授权并备份」,**授权框又弹了一次**;
第二天再开面板, 又被要求重新授权 —— 于是问:"怎么老是弹让我重新赋权的窗呢。"

查用户的 Chrome 偏好(`Default/Preferences` → `profile.content_settings.exceptions`)就明白了:

| 键 | 值 | 含义 |
|---|---|---|
| `file_system_access_chooser_data` | 有我们(`writable: true`) | 选文件时用户点了"允许写" |
| **`file_system_access_extended_permission`** | **空** | **没有"持久授权"记录** |
| `file_system_access_restore_permission` | **空** | 没有可恢复的授权 |

也就是说那次写权限只活在**当时那个文档**里。而扩展弹窗**每次用完就关** ⇒ 每次备份都要重新授权 ⇒
**必然反复弹框, 这不是代码能修的**, 是这套 API 的授权模型(Chrome 只给"常访问的站点"持久授权,
扩展 origin 不在其列)。

⇒ 决定:**整条 File System Access 路线撤掉**(连同"写不成就不写"那套 needAuth 状态、IndexedDB 句柄、
红字警告一起删), 换成不需要任何权限的**下载目录相对子文件夹**。老版本留下的痕迹
(`backupStrategy` 键、状态里的 `needAuth`/`hint`)在开面板时清掉, 否则用户明明已经没有自选位置了,
还会被那条"权限被收回"的提示跟着。

**留下的教训**:① 一个"能跑"的 API 不等于**能用**——授权寿命、弹框频率都是设计的一部分, 要在
真机上待够一段时间才看得出来; ② 更早能发现的办法: 直接读 Chrome 的偏好表看有没有
`*_extended_permission` 记录。**"浏览器给不给持久授权"是可以在动手之前先查的。**

若将来真要任意路径, 只剩"每次弹保存框"(`saveAs: true`)——对自动备份来说不可用, 除非改成
纯手动导出。

## 「文件位置」这个口子

设置页「功能」里一行:**备份文件 → 〔文件位置〕**,点一下 `chrome.downloads.show(id)` 在访达里选中该文件。
下载记录被清过、或从没备份过 → 退化成 `showDefaultFolder()` 打开下载文件夹,并提示"还没有备份文件"。


为了这一行,manifest 新增 `"downloads"` 权限(提示语是"管理您的下载内容")。**这是整个功能的唯一新增权限** —— 没有它,既不能自动写文件,也不能在访达里定位文件。

## 恢复

设置页「功能」→「从备份恢复」→ 选文件。规则/开关/外观一起写回,随后 `location.reload()`——
面板是"开的时候读一次 storage"的结构,而恢复可能连带换掉主题、收起集合、撤销栈,逐块刷新很难一致,**重载是唯一一致的做法**。

写入走**白名单**:只认上表里的键。手改过的、或者别人塞进来的 JSON 无法往库里写别的键(测试里用 `野生键` / `tgs-evil` 验过)。

## 边界

- **不是同步,也不碰账号。** 不登录 Chrome 账号、不做云端、不做多机合并;整个备份只用到
  `chrome.storage.local` + `chrome.downloads` 两个本地 API,**不发任何网络请求**
  (全仓库没有 `fetch` / `XMLHttpRequest` / `WebSocket`,也没有 `chrome.identity`,
  `storage.sync` 一处都没用)。要跨机器就自己把那个 JSON 拷过去。
- **不是归档的备份。** 见上表。
- **恢复会覆盖,不合并。** 规则以备份为准(与规则编辑器里"导入 JSON"的合并语义不同 —— 那是编辑器内的操作,这是整库恢复)。

## 自检

```bash
# 当前库里有什么(离线读 Chrome 的 leveldb, 取每个键最后一次写入)
# 备份文件在不在、内容对不对
cat ~/Downloads/tab_group_rule_bak.json | head -20
```

## 2026-11-27 演进：撤掉 downloads 自动备份，改为手动导出/导入 + 变更提醒

上面那套「打开弹窗就自动往下载目录写一份」在真实使用里攒出了四个实测缺陷，这一版整段撤掉：

1. **短命弹窗截断 `backupState.sig` 落库，形成每次唤起都下载的死循环**：弹窗是 100ms 量级的文档，
   写文件之后 `chrome.storage.local.set({ backupState })` 往往还没落库弹窗就关了。下次 ⌘E 打开时
   `maybeAutoBackup` 读到的是旧 `sig`（或没有），判定「内容变了」⇒ 又写一遍。用户看到的现象是
   **每按一次 ⌘E，下载目录就多一个文件**，而配置其实一个字都没改。
2. **`pagehide` 无锁并发二次触发**：「面板打开时」与「面板关闭时」两个触发点共用同一份状态，
   却没做互斥；面板开着的期间一改配置（防抖 1.2s）又碰上关面板，两次写盘并发，同一份内容写两遍。
3. **`tgs-collapsed` / `tgs-view` 临时 UI 态污染指纹**：折叠集合、当前视图（分组/平铺）被算进
   `data.prefs`，用户随手收个组、按 Tab 切个视图，指纹就变 ⇒ 面板一开就认为「配置变了」并写盘，
   把缺陷 1 的死循环再次放大。它们不是「用户配出来的东西」，不该进备份，更不该进指纹。
4. **`onDeterminingFilename` 漏 `return true`**：`background.js` 那个抢文件名的监听里是异步
   `storage.local.get(...).then(suggest)`，但监听器没有同步 `return true` 表示「稍后应答」——
   Chrome 直接丢弃这个异步 `suggest`，下载管理器接管时名字照样被改成 `下载.json`（病例三的修法
   事实上从未生效）。

### 新口径

- **移除 `downloads` 权限**（`manifest.json`），`background.js` 删掉整个 `onDeterminingFilename`
  监听与 `BACKUP_FILENAME` / `BACKUP_URL_MARK` / `BACKUP_FOLDER_KEY` 常量；`background.js` 与 `src/`
  里不再出现 `chrome.downloads`。
- **手动导出**：设置页「功能」→「导出备份…」触发 `window.showSaveFilePicker({ id: 'tgs-backup', … })`，
  用户可挑任意目录，浏览器按 `id` 记住上次位置；不走下载管线，因此不受下载管理器改名影响，
  也不产生下载记录。不支持该 API 时降级为普通 Blob `<a download>`（仍是用户主动点击）。
- **手动导入**：同一行「恢复…」选一份 JSON，按 `LOCAL_KEYS` / `PREF_KEYS` 白名单写回，非法 JSON / 错误
  `format` 报错且不破坏已有数据。
- **未导出变更提醒**：导出成功才记 `backupState`（`at` / `sig` / `bytes` / `groups` / `hosts` / `name`）。
  从未导出过的用户不打扰；导出过之后配置有改动，设置页「功能」tab 与「配置备份」行亮小圆点，
  文案变为「有未导出变更 · 上次导出 …」。恢复成功后把 `backupState` 重算成恢复后的指纹，状态直接干净。
- **旧键清理**：`autoBackupEnabled` / `backupFolder` / `backupStrategy` 与 `backupState` 里的
  `id` / `folder` / `needAuth` / `hint` / `mode` 在开面板时一次性清掉。

端到端验证见 `probes/tgs-backup-manual.mjs`（无 downloads / 无旧 DOM / 取消不出声 / 白名单 /
不把折叠与视图算进指纹 / 恢复后不亮脏圆点 / 遗留键清理）。

### 2026-11-27 二次演进：放弃 `showSaveFilePicker`，改「一键 Blob 导出 + 面板内拖放/粘贴恢复」

`showSaveFilePicker` 这一版上线当天就被真实场景否掉了：

- **贴图标弹窗里一弹系统保存框就死**。保存框抢走焦点，Chrome 立刻销毁弹窗文档 —— 框还挂在屏幕上
  等用户选路径，弹窗的 JS 上下文已经没了，`createWritable()` / `write()` 与 `backupState` 落库
  一个都没执行。用户看到的是「点了导出、选了目录、提示也弹了，回来还是『有未导出变更 · 上次导出
  7 周前』」。这不是时序能绕过去的，是弹窗文档的生命周期决定的。
- **转交独立窗口能跑通，但体验割裂**。把 `{ pane:'func', backup:'export'|'restore' }` 发给
  background、让它开 `popup.html?win=1&…` 再由设置页承接，确实写得出文件；代价是「点一下导出」
  变成「先弹一个窗口」，还要维护一次性 URL 参数、参数清理、以及面板 `visibility` 过渡期间的
  聚焦时序（同一帧 `focus()` 无效，得 rAF + 补试）。为一个「导出 JSON」不值得。

**最终采用：一键 Blob `<a download>` 导出 + 面板内拖放/粘贴恢复弹层。**

- 导出：与规则导出同一个动作 —— `new Blob([JSON])` → `URL.createObjectURL` → `<a download="tab_group_rule_bak.json">`
  → `click()` → 1s 后 `revokeObjectURL`。零弹窗、零权限、同步完成，贴图标弹窗 / 独立窗口 / 普通
  标签页三种形态行为完全一致。落点退回浏览器默认下载目录，但那是**用户主动点出来的那一次**，
  不是自动写盘（旧的自动备份与 `downloads` 权限都没有回来）。
- 恢复：点「恢复…」在当前设置面板上弹 `.backup-restore-layer`，一个 textarea 同时承担**拖放**
  （`dragover` 高亮边框、`drop` 读文件内容填进去供核对）与**粘贴**；校验失败在弹层内红字提示、
  不关弹层。只有非贴图标弹窗（`chrome.tabs.getCurrent()` 返回真实 Tab）才额外显示「选择文件…」
  —— 贴图标弹窗里系统文件框同样会杀掉文档。
- 一并撤掉：`background.js` 的 `findStandaloneWindow` 回到 `documentUrl === STANDALONE_URL` 全等匹配、
  `openStandalone()` 回到无参、`open-standalone` 消息不再携带 `pane` / `backup`；`main.js` 删掉
  一次性 URL 参数承接块（开设置页 → 切 tab → 抢焦点）与那两条「已在独立窗口打开」提示。
  Esc 关弹层的守卫留在 `main.js` 顶层（弹层叠在设置面板上，这一下只该关弹层）。

## 后续演进（v1.5.1+）

1. **可选本机桥接（Native Messaging 原地追加历史）**：新增 `native-host.sh` / `native-host.ps1` 本地助手，支持 `backup-append`、`backup-read`、`rules-append` 等动作。连接后点击导出直接原地追加到 `~/Downloads/tab_group_rule_bak.json`（在 `history[]` 中最多保留最近 50 份快照，单次读取上限 `MAX_BACKUP_READ_BYTES = 850000`），避免重复生成 `(1).json` 副本，恢复弹层也支持直接「读取默认备份」并切换历史版本回滚。未安装本机桥时仍静默降级为零依赖的 Blob `<a download>` + 面板内拖放/粘贴恢复弹层，且 **`manifest.json` 依然不请求 `"downloads"` 权限**。
2. **远端 `manifest.json` 只读版本检查**：`src/bg/updater.js` 与 `src/features/updater.js` 仅向 GitHub 公开仓库的 `manifest.json` 发起只读 `GET` 请求比对版本号以提示更新；**用户标签页、分组规则、备份内容与外观偏好均不上传或离开本机**。
