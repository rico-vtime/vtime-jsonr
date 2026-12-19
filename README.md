# VTime Jsonr

基于 **Rust + Tauri v2 + React + TypeScript** 构建的 macOS 原生大体积 JSON / NDJSON 解析、多级表格可视化与节点检索桌面工具。

## 核心能力

- **大型 JSON / NDJSON 零拷贝索引**：使用 `memmap2` 内存映射文件与非递归单遍字节偏移 Arena（CSR 扁平树结构），避免把整棵 JSON AST 传入前端内存；支持自动识别 `.json` 与 `.ndjson` / `.jsonl`。
- **多视图浏览**：
  - **Tree 树形视图**：虚拟滚动（`@tanstack/react-virtual`）+ 超大数组/对象分页窗口加载（单页 200 项，支持搜索直接跳转到百万级数组深处）。
  - **Table 表格视图**：自动推荐高价值数组/字典节点，支持 **1x–4x 嵌套对象扁平化**、多列类型推断、**全列过滤 + 多条件筛选（包含/精确/数值比较/空值）**、数值感知排序、嵌套节点下钻面包屑与 **Rust 侧直出 CSV 导出**。
  - **Columns 分栏视图**：macOS Finder 风格的 Miller Columns 多栏层级浏览。
- **节点检索与 JSONPath**：
  - 支持 **模糊 / 精确 / 正则 / JSONPath**（含 `$..field`、`[start:end]`、`[?(@.price > 20 && @.active == true)]` 等过滤表达式），支持仅搜 Key / 仅搜 Value / 限定当前选中子树范围，并一键展开祖先链路定位。
- **节点详情检查器**：
  - 一键复制 `JSONPath`、`JSON Pointer`（RFC 6901）、格式化/原始切片预览、智能识别颜色/URL/时间戳，以及将任意节点流式导出为独立 JSON 文件。

## 开发与构建

```bash
# 安装前端依赖
npm install

# 运行 Rust 引擎单元测试
cd src-tauri && cargo test

# 启动桌面端开发模式
npm run tauri dev

# 构建 macOS .app 安装包
npm run tauri build -- --bundles app
```
