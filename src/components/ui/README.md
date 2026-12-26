# PersonCut 基础控件

`button`、`input`、`select`、`checkbox`、`switch` 来自 shadcn/ui 官方 `new-york` registry，保留其 MIT 授权。上游源码随项目保存，交互由对应的 Radix primitive 提供；`select-field` 是项目内的受控选择器封装。

上游来源：`https://ui.shadcn.com/r/styles/new-york/{组件名}.json`。主题变量在 `src/styles.css`，组件工具类配置在 `tailwind.config.ts`。

`dropdown-menu` 基于同一官方 registry 的组件，保留外观菜单所需的触发器、浮层与单选项，选中标记改为勾，焦点背景使用项目的中性灰色。授权沿用本目录的 MIT LICENSE。

项目使用 Tailwind CSS 3.4 与 tailwind-merge 2，兼顾现有 macOS 13 / Safari 16 支持范围。后续升级时应一起验证 Tailwind、组件源码和 WebKit；不要直接覆盖成仅支持更新浏览器的模板。

项目调整包括复选框的半选图标、18px 尺寸，以及两套主题的焦点与输入框样式。动态 CSS 类应使用源码中可扫描的完整字符串，避免构建时遗漏状态样式。

新增控件优先从上述官方 registry 获取，提交源码和实际所需依赖。验收命令：`npm test`、`npm run build`、`npm run test:ui`；首次运行 WebKit 测试需 `npx playwright install webkit`。
