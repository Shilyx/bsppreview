# CS 地图预览器

一个纯前端的 GoldSrc（CS 1.6 / Half-Life）BSP 地图预览器。直接读取 `.bsp`（v30），配合 WAD3 资源显示完整纹理与烘焙光照，无需安装游戏或转换格式。

## 快速开始

- 双击 `index.html`，或双击 `打开预览器.bat`。
- 点击「打开地图 / WAD」选择一个 `.bsp`，可同时多选 WAD。
- 更推荐点击「打开文件夹」选择 **cstrike 目录**（或同时包含 `maps` 和 WAD 的目录），页面会扫描其中的 `.bsp` / `.wad`，然后在左侧地图库里切换预览。
- 也可以直接把 `.bsp`、`.wad` 或整个文件夹拖进页面。

浏览器出于安全限制不能自动读取任意本地路径，所以必须由你手动选择文件或文件夹；文件只在浏览器内读取，不会上传。

## 纹理

纹理按以下顺序解析：

1. BSP 内嵌的纹理（含调色板）
2. 已载入 WAD 中同名纹理（WAD3，支持每个纹理自带调色板）
3. 缺失时显示带纹理名的占位棋盘格

`worldspawn` 中 `wad` 键列出的 WAD 会被优先匹配；如果缺少 WAD，顶部会提示并可以直接补加，补加后会自动重新载入当前地图并保留相机位置。

> CS 1.6 的贴图大多在 WAD 里。只选一个 `.bsp` 时能正常显示几何和光照，但外部纹理会是占位图。

## 操作

### 漫游（默认）

- 鼠标拖动：转向（未锁定鼠标时）
- 点击画面：锁定鼠标；`Esc`：解锁
- `W A S D`：移动
- `空格` / `C`（或 Ctrl）：上升 / 下降
- `Shift`：加速
- 滚轮：调整移动速度
- `R`：回到出生点

载入地图后若有出生点，会自动进入漫游并站在出生点位置。

### 环绕

- 左键拖动：旋转
- 右键拖动：平移
- 滚轮：缩放
- 双击画面：进入漫游
- 顶部「复位」或 `R`：全图视角

### 显示选项

顶部右侧的开关：

- **纹理**：开/关贴图（关闭后只看光照）
- **光照**：开/关烘焙 lightmap
- **线框**：线框模式
- **标记**：出生点标记
- **区域**：炸弹区 / 人质救援区 / 购买区线框
- **顶面**：显示/隐藏朝下的顶面，便于俯视查看室内

## 功能

- 解析 GoldSrc BSP v30：实体、面、边、纹理、texinfo、模型、lightmap
- WAD3 纹理读取（按需切片读取，不一次性载入整个 WAD）
- BSP 内嵌纹理 + 调色板、`{` 开头遮罩纹理透明处理
- 天空面、液体面（水/史莱姆/岩浆）单独渲染
- 大面自适应细分，把 lightmap 采样到顶点色，保留光照渐变
- 刷子实体（门、墙、可破坏物等）按 `model *N` 渲染，并应用 `origin` / `angles`
- 出生点标记、炸弹区/人质区/购买区区域框
- 地图信息、纹理来源统计、缺失 WAD/纹理提示、实体列表（可按类名/目标名搜索并定位）
- 漫游 / 环绕双相机，支持高 DPI、窗口自适应

## 通过 URL 自动载入（可选）

如果把它放在本地 HTTP 服务器上，可以用 URL 参数直接打开地图（仅支持同源可访问的路径）：

```bash
python -m http.server 8000
```

```text
http://127.0.0.1:8000/index.html?map=maps/de_dust2.bsp&wad=cstrike/cs_dust.wad
```

- `map`：BSP 路径
- `wad`：可重复，或使用逗号分隔多个 WAD

`file://` 打开时 `fetch` 会被浏览器阻止，请使用按钮选择文件。

调试模式：追加 `&debug=1` 会在顶部显示帧数、draw call、三角形数等渲染信息，并暴露 `window.__CSV_DEBUG__`。

## 已知限制

- 静态预览：不播放门/升降机等实体动画，刷子实体按初始位置渲染
- 不使用 BSP 节点/PVS 做遮挡剔除，会绘制全部可见面（大图仍可交互，但初始构建需要一点时间）
- 天空以纯色平面代替完整 skybox 贴图
- 透明/发光渲染模式只做近似处理（完全透明的刷子会被跳过），不完整复刻混合模式
- 不渲染 sprite、studio 模型、粒子、声音等实体附加内容
- 像素调色板按浏览器 sRGB 流程处理，未复刻 GoldSrc 的 texgamma，颜色可能与游戏内有轻微差异
- 仅支持 GoldSrc BSP v30；不支持 Source 引擎的 BSP（VBSP）
- 需要较新的 Chrome / Edge（使用 WebGL2、Pointer Lock、File System Access 之外的常规 File API）

## 文件结构

```text
index.html            页面结构
css/style.css         界面样式
js/three.min.js       three.js r159（MIT）
js/util.js            通用工具 / 实体字符串解析
js/bsp.js             GoldSrc BSP v30 解析
js/wad.js             WAD2 / WAD3 目录与纹理读取
js/textures.js        BSP 内嵌纹理 / WAD / 占位纹理
js/scene.js           BSP → three.js 场景（几何、光照、实体、标记）
js/controls.js        漫游 / 环绕相机
js/app.js             文件载入、UI、渲染循环
test/                 合成 BSP/WAD 生成与解析/渲染测试
```

## 测试

```bash
node test/gen_assets.js     # 生成合成 BSP + WAD 测试资源
node test/test_parser.js    # 解析与 WAD 解码测试
```

渲染冒烟测试使用 `test/browser_test.html`（需要本地 HTTP 服务器），`test/capture_cdp.js` 是开发用的 Chrome CDP 截图工具。

## 许可

- `js/three.min.js` 为 three.js r159，遵循 MIT License。
- 其余代码可自由用于个人项目。
