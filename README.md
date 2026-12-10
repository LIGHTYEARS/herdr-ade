# Herdr ADE

安装目标是这台 Mac 上的 Herdr App 0.1.21 和 herdr-core 0.1.23。按键以 Herdr TUI 0.9.5 的默认绑定为基础。App 的终端仍由 herdr-core 管理。要访问 TUI 服务上的原有会话，用原生 TUI 标签。

## 常用操作

先按 `Ctrl+B`，松开后再按右列的键。单独按 `Esc` 取消。

| 操作 | 后续键 |
| --- | --- |
| 查看或搜索所有映射 | `?`，然后 `/` 搜索 |
| 新建、切换、关闭标签 | `c`（输入名称或回车接受默认名）、`n/p`、`1…9`、`Shift+x` |
| 向右、向下分屏 | `v`、`-` |
| 移动、交换、循环窗格 | `h/j/k/l`、`Shift+h/j/k/l`、`Tab/Shift+Tab` |
| 放大、关闭、调整窗格大小 | `z`、`x`、`r`。调整模式里用 `h/j/k/l`，`Enter` 退出 |
| 切换机器 | `m`，再按机器编号或用 ↑↓、Enter 选择 |
| 工作区导航、跨工作区搜索 | `w`、`g`。在 `w` 模式用 `1…9` 选当前机器的工作区，在 `g` 模式用 `/` 搜索、`Ctrl+N/P` 选择结果、`Enter` 直接跳转 |
| 创建 Git worktree、打开已有 worktree | `Shift+g`、`Option+g` |
| 滚动记录、复制模式 | `e`、`[` |
| 显示或隐藏左栏、打开文件侧栏 | `b`、`i` |
| Git 变更、Agent 收件箱 | `Option+i`、`Option+o` |
| 跳转到最近一条待处理或完成的 Agent 状态 | `o` |
| 当前工作区的原生 Neovim 标签 | `Shift+E`，再次使用会回到同一个编辑器 |
| 原生 TUI 标签 | `Option+t`，可选本机或已登记的远端机器 |
| 最小化窗口并保留运行中的终端 | `q` |
| 把前缀交给终端程序，例如 tmux | 再按一次 `Ctrl+B` |

快捷键帮助可用 `/` 搜索、`Home/End` 跳到首尾，按 `Enter` 关闭。搜索时用 `Ctrl+N/P` 滚动，`Esc` 清除搜索。

ADE 的新建名称、重命名和搜索输入支持 TUI 的行首、行尾、逐词移动以及剪切回填。例如 `Ctrl+U` 剪切光标前的内容，`Ctrl+Y` 回填。剪切内容跟随当前输入框，不占用系统剪贴板。

复制时可用前缀快捷键切换窗格或标签。切回原终端后，按 `Ctrl+B [` 恢复选区。如果选区覆盖的任一行已变化，ADE 会清除旧选区。

复制模式支持方向键、`w/b/e` 和大写词移动、`{/}`、`g/G`、`0/^/$`、整页和半页、`v/V` 选区、`/` 或 `?` 搜索、`n/N` 重复、`y` 或回车复制。搜索输入中按回车提交查询。退出后恢复进入时的滚动位置。编辑滚动记录读取最多 10,000 行历史，在本机的 `VISUAL` 或 `EDITOR` 中打开，默认用 vi。编辑器用临时终端运行。

原生 TUI 标签接收 `Ctrl+B`，随后由 TUI 原有键表执行动作，包含本机的 `prefix+i` 插件。保留自动生成的 `Herdr TUI / …` 标签名可维持前缀转发。远端列表读取 herdr-core 已登记的常驻 SSH 机器。App 通过已有的 herdr-core 连接，在所选机器上启动该机器自己的 TUI；连接和会话是否可用由 TUI 自己报告。

### Neovim 编辑器

在项目终端按 `Ctrl+B`，松开后按 `Shift+E`。第一次会在该终端的工作目录启动 Neovim 并加载这台机器上的个人配置。再次按这组键会回到当前工作区的编辑器。`:w` 保存，`:wq` 保存并退出。升级时，已打开的标签继续运行原版本；下次使用快捷键会进入新版。

正文、语法高亮、分屏、项目树和文件预览都在本机用 GPUI 绘制。工作区里的 headless Neovim 处理按键映射、缓冲区、撤销和写盘。两端通过结构化 RPC 交换文本增量、窗口、选区、诊断和搜索结果。Snacks 在项目所在机器上查找并排序文件。

- 从状态栏或惯用的 Neovim 映射打开文件搜索。搜索框在上方居中，左侧列出结果，右侧预览。单击选择，双击或按 Enter 打开。按 Esc 或点击面板外可返回原来的窗口和光标位置。
- 全文搜索逐条显示命中的代码和文件行号。预览定位到选中的匹配，回车在正文打开该行。
- 项目树可拖动调整宽度。单击目录展开，选中文件在对应编辑分屏预览，双击打开。文件树与搜索各自保留输入焦点。
- 编辑区、文件搜索和项目树筛选使用 GPUI 的原生文本输入。输入法确认候选词后才提交到 Neovim。底部状态栏显示模式、位置和当前行诊断；命令行及补全列表有独立视图。

工作区需要 Neovim 0.11+，文件搜索与项目树需要 snacks.nvim。本机需要 Python 3、msgpack（可使用 pip 自带版本）以及访问远端机器的 SSH 连接。大文件会在光标附近分段加载。插件专用虚拟文字、终端缓冲区和未适配的插件浮窗有显示限制。块选择的矩形高亮需要下节的宿主扩展。

编辑器在工作区机器上通过用户的登录 shell 启动，继承其中配置的开发工具。Neovim 消息显示在状态栏，点击提示可复制完整错误。

`python3 verify_neovim.py` 验证编辑协议。用 `python3 verify_neovim.py --go SSH目标` 验证实际工作流：在远端创建临时 Go 项目，用远端个人配置从项目树打开 `main.go`，等待 gopls 附着并确认它能返回 `main` 符号。

#### macOS 宿主的矩形选区

官方 Herdr App 0.1.21 给 mod 提供单选区接口。按 `Ctrl+V` 后，Neovim 仍会按矩形范围复制或删除；官方 App 只能标出光标所在字符。仓库的 [宿主补丁](installer/editor-selections.patch) 给 GPUI Editor 加上多段选区接口。它根据 Neovim 的屏幕列，按行标出选中的文字，支持 Tab、中文和 emoji。

补丁基于 [Herdr App v0.1.21](https://github.com/herdrdev/herdr-app/tree/v0.1.21)，构建使用与该版本 CI 一致的 Rust 1.95.0 和 Zig 0.16.0。在该 tag 的干净检出中执行：

```sh
git submodule update --init --depth 1
git apply /path/to/herdr-ade/installer/editor-selections.patch
cargo +1.95.0 test --locked -p herdr-shell --lib a_script_editor
cargo +1.95.0 build --locked -p herdr-app
```

## 与 TUI 的行为差异

- App 通过本地热重载更新自己的键表。App 的 `Shift+r` 检查当前布局和已加载的配置状态，并报告错误。
- App 模式的 `i` 使用 App 的 Files 面板，Git diff 用 `Option+i`。TUI 标签中的 `i` 进入原先的 herdr-sidebar 插件。
- App 用可见终端的选区和滚动 API 实现复制。保留历史范围、屏幕重排、Unicode 词边界和在没有有效可见终端时的行为受 App API 限制。
- App 和 TUI 各有服务。ADE 的收件箱展示已连接 herdr-core 上通过 OSC 7501 报告状态的 Agent。TUI 原有工作区、窗格和 Agent 在 TUI 标签内操作。
- `Cmd+Shift+L` 可以切换回原有 App 布局。前缀在各 App 布局中可用，Files、Changes 和收件箱的固定侧栏在两套 ADE 布局中可用。

## 工作区和标签编号

先用 `Ctrl+B m N` 选机器。本机排第一，其余按机器名称排序。用此菜单离开一台机器后，切回时优先恢复离开时的工作区。首次进入空机器会新建工作区。
每台机器的 App 工作区独立从 1 编号。侧栏和 `Ctrl+B w` 使用同一顺序。`Ctrl+B w N` 只在当前机器内跳转，`Ctrl+B N` 只在当前工作区内选标签。原生 TUI 标签的前缀由所连接的 TUI 会话处理。
这些编号只用于显示，切换、拖动排序或收起标签时会重新计算。前九项可用数字键直达，
收起的标签不占编号。已有的数字前缀会在显示时替换成当前编号。

## Omarchy 风格

工作台采用直角。面板、标签、列表选中行、输入框、按钮和 ADE 浮层的圆角半径统一为 0。键盘焦点用强调色描边表示。连接状态圆点、进度环和 macOS 窗口按钮沿用各自的形状。Herdr 0.1.21 为通知绘制外框，通知 mod 负责正文、状态点和操作。

`herdr-ade-omarchy` 是同一套 ADE 操作的另一种外观。它使用 Tokyo Night 配色、方角描边、分块侧栏、顶部状态栏，以及 Tokyo Night 的落日湖景壁纸。工具栏显示当前机器、工作区和 Git 分支。点击机器名称即可打开与 `Ctrl+B m` 相同的选择器。侧栏按机器显示工作区数量，默认展开当前机器，也可以手动展开其他机器。底部的 Agents 显示已上报状态的终端数。为零时只显示计数；有 Agent 时可展开查看，待处理数量会显示在标题里。至少有两个 Agent 时，展开后可切换排序。

工作台右上角用单色图标和非零计数显示 Agent 状态：时钟表示待处理，对勾表示已完成，终端符号表示运行中。悬停可看状态名称，点击可按该状态打开收件箱。空目录、干净的 Git 工作区和空收件箱只保留面板标题及必要控件，搜索无结果、首次加载和读取错误仍有提示。

工作区和标签把快捷键编号与名称分开显示，长标签名缩略时仍能看到编号。右下角的前缀提示把键放在动作前面。双击工作区或标签名称，或用 `Ctrl+B Shift+W`、`Ctrl+B Shift+T`，都可在窗口居中偏上的输入框中编辑原名。直接输入替换选中的名称，回车保存，Esc 取消。
全屏使用时，短标签只占名称所需的宽度，较长名称分享余下空间。Files 和 Changes 在有空间时显示文字，工具提示可查看被截断的标签全名。机器和工作区选择器用 ✓ 标记当前位置，允许用 ↑/↓ 或 `Ctrl+P/N` 预览、`Home/End` 跳到两端，回车进入。终端和界面字体跟随 Herdr 的 Look 设置。
在 Herdr 中按 `Cmd+Shift+L`，可在原布局和 Omarchy 风格间切换。
布局和主题由本项目独立实现，壁纸来源和许可证见 [素材说明](assets/omarchy/README.md)。

## 安装与检验

```sh
cd ~/workspace/herdr-ade
python3 install.py
herdr-app do layout.switch --name herdr-ade
python3 verify.py
python3 verify_native.py
```

安装器在临时目录中生成布局和 mod，并用 `herdr-app check` 验证。编号版侧栏和标签栏使用本机 Herdr 自带的 mod 和仓库中的 [编号补丁](installer/numbered-navigation.patch)。安装器只替换有变化的文件，覆盖前按原相对路径备份到 `~/.config/herdr-app/ade-backups/<时间>/`。后续安装保留个人布局中的面板设置。

卸载快捷键时可将首次安装的 `keys.json` 恢复到 App 目录。若此后增加过其他快捷键，编辑当前键表并去掉 `global`、`terminal` 的 `ctrl-b` 以及 `mod:ade-prefix` 段，就能保留后加的快捷键。

`verify.py` 驱动运行中的 App，在独立测试工作区验证拓扑、终端列宽、编辑器、Agent 跳转及前缀的字节转发，完成后恢复原来的工作区和焦点。它走与按键相同的 mod 命令处理器，物理按键事件需要 macOS 窗口输入工具验证。`verify_native.py` 用独立配置和状态启动临时的 TUI 服务，验证 App 转发的前缀能在 TUI 中新建标签。

设计参考了 Gallery 的 [Tmux prefix](https://herdr.dev/mods/herdrdev/tmux-prefix/) 和 [Dynamic Board](https://herdr.dev/layouts/Isitea/herdr-dynamic-board/)。运行时接口以本机的 `~/.config/herdr-app/AGENTS.md`、`herdr.d.ts`、`herdr-app commands` 及 `hc schema` 为准。

### 动态界面验收

在独立的 Omarchy 验收窗口运行下面的命令。将 `HERDR_APP_HOME` 指向该窗口的配置目录。截图只保存到指定的本地新目录，画面可能包含已连接机器的工作区名称。

```sh
python3 verify_ui.py --check-pixels /tmp/herdr-ui-review-$(date +%s)
```

脚本创建六个临时本机工作区，在其中一个打开九个标签，依次检查列表首尾、搜索与筛选、重命名校验、关闭确认、分屏聚焦与缩放、复制模式、Files / Changes 和收件箱。一个临时终端通过 OSC 7501 上报运行、待处理和完成状态。检查还会在跳转列表打开时关闭前一个标签，确认回车仍进入原本高亮的目标。结束时清理临时工作区并恢复入口焦点。`--check-pixels` 使用 ImageMagick 比较帮助浮层在首页和末页的实绘边界。键鼠输入、远端机器切换以及宿主设置界面的响应速度需在对应环境单独验证。
