# PDF 标注（PDF Annotations）

一个思源 PDF 标注汇总面板，参考 [Obsidian PDF++](https://github.com/RyotaUshio/obsidian-pdf-plus) 的“标注管理”部分。

它**不修改 PDF 文件**，也**不复刻** PDF++ 的“Markdown 选区链接 → PDF 高亮”。它只把思源原生 PDF 标注汇总到一个面板里。

## 功能

- 扫描 `data/assets` 下的 PDF，读取对应的标注文件 `<pdf>.sya`。
- 列出标注：
  - 文本/引文；
  - PDF 名称；
  - 页码；
  - 颜色；
  - 类型（文本 / 矩形）。
- 按 PDF、颜色、类型、文本搜索筛选。
- 复制标注为 Markdown 引用 + 思源文件标注引用。
- 插入到当前编辑器。
- 点击标注打开对应 PDF 位置。
- **自动捕获**：创建新 PDF 标注后弹出笔记框，把引文 + 笔记 + 标注引用追加到目标文档。
- 每条已有标注上也有 **记笔记** 按钮，可手动追加到目标文档。

## 使用

1. 点顶栏图标，或在命令面板执行 `打开 PDF 标注`。
2. 打开 **PDF 标注设置**，设置 **目标文档**（或点“使用当前文档”）。
3. 按需开关 **自动捕获新标注**。
4. 在 PDF 里标注；弹出捕获框后写笔记，选择：
   - **插入并记笔记**；
   - **仅插入标注**；
   - **跳过**。
5. 面板里继续用筛选和 `复制` / `插入` / `打开`。

复制格式：

```markdown
> 标注内容

<<assets/example.pdf/20261211210000-abc1234>>
```

## 数据与接口

- PDF 列表：`/api/file/readDir` 扫描 `data/assets`；
- 标注：`/api/asset/getFileAnnotation`，路径为 `<pdf>.sya`；插件不写标注文件；
- 打开：`openTab({pdf: {path, page, id}})`；
- 捕获/笔记：`/api/block/appendBlock` 追加到目标文档；
- 设置：`data/storage/petal/pdf-annotations/settings.json`。

## 限制

- 不编辑 PDF 文件、大纲或页面；
- 不扫描带 `page/selection/color` 参数的 Markdown 链接，也不渲染回链高亮；
- 自动捕获只识别插件运行期间、由 PDF 阅读器实际插入 DOM 的新标注；外部 API 直接写入的标注不会被捕获；
- 只扫描 `data/assets`（深度 4，最多 500 个 PDF），最多加载 5000 条标注；
- 仅桌面端 / 浏览器桌面端；
- 需要 SiYuan 3.9.0+。

## 来源说明

功能灵感来自 Obsidian PDF++（MIT）。这是基于思源自身标注 API 的独立实现，不包含 PDF++ 代码。
