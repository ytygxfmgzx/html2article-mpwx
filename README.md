# html2article-mpwx

将带有行内样式的 HTML 代码一键注入微信公众号图文编辑器正文，并自动处理图片上传到微信 CDN。

## 安装

1. 打开 Chrome，访问 `chrome://extensions/`
2. 开启「开发者模式」
3. 点击「加载已解压的扩展程序」，选择本项目目录；已安装用户点击刷新按钮即可升级到 v1.2
4. 在微信公众号编辑器页面点击工具栏图标即可打开右侧常驻边栏

## 使用流程

1. 在右侧边栏文本框中粘贴 HTML 代码或整页源代码
2. 插件自动检测 HTML 中的 `<img>` 图片，根据类型分别处理：
   - **远程图片 / data:URL 图片**：自动下载、预检转码并上传到微信 CDN
   - **本地图片**：提示需要上传，支持「选择文件夹上传」或「选择图片文件」双入口匹配上传
   - **微信 CDN 图片**：自动识别为微信原链并直接纳入列表与批量复制
3. 图片处理区常驻首屏可见，每行左侧提供实时缩略图，点击可原比例查看大图；已就绪图片支持单条复制，也支持一键批量处理：
   - **替换输入框链接**：直接将输入框内的本地、外链与内联 base64 图片链接替换为微信 CDN 地址，不清空上传列表、不触发重复上传
   - **复制替换后 HTML**：一键复制完成图片替换与样式内联的完整 HTML
   - **复制全部链接**：支持切换 `纯链接`、`名称映射`、`Markdown`、`JSON` 四种格式一键导出
4. 选择插入位置（开头、末尾或替换全文），点击「注入到正文」即可插入编辑器正文；也提供常驻「复制富文本」按钮供手动 `Ctrl + V`
5. 支持 `Ctrl + Enter` 快捷注入

## v1.2 主要改进

- **右侧常驻边栏与会话持久化**：接入 Chrome `sidePanel` 与 `chrome.storage.session`，选择本地文件或切换标签页不再关窗丢进度，每次操作动态读取当前激活的微信编辑页。
- **批量图片链接三件套与实时缩略图**：新增一键替换输入框链接、一键复制替换后 HTML、四格式一键复制全部链接（含已有微信原链）；每行提供统一 `38×38` 实时缩略图（带 `no-referrer` 防盗链与占位降级）及点击查看大图弹层。
- **SVG 与视频号兼容保护**：仅扫描 `<img>` 标签；保留文档级 `<style>` 对 `<svg>` 及图形元素的样式内联，跳过 `animate`、`animateTransform`、`animateMotion`、`set`、`mpath`、`defs`、`title`、`desc`、`style` 等标签；保持原生 `insertAdjacentHTML` 注入路径，完整保留内联 `<svg>` 动画与微信视频号插入状态。
- **上传与注入稳定性加固**：按 `src` 去重修复重复图计数锁死；本地路径 URL 解码并剥离查询参数；离屏 Canvas 自动转换 `webp`、`avif`、`bmp` 及超 8MB 图片并原样透传 GIF 动图；多源读取微信凭证并严格校验合法 `cdn_url`；失败自动退避重试并透出原因，支持单张或批量重试，绝不静默删掉失败 `<img>`；注入后做 180ms DOM 留存复检，首绘冲掉时自动重试 1 次，仍失败时自动写入富文本剪贴板兜底。

## 图片处理流程

插件将 HTML 中的 `<img>` 按 `src` 类型分为四类并按首次出现顺序去重：

| 分类     | src 示例                      | 处理方式                                                  |
| -------- | ----------------------------- | --------------------------------------------------------- |
| 微信 CDN | `https://mmbiz.qpic.cn/...`   | 识别为微信原链，直接跳过上传并纳入列表与批量导出          |
| 远程图片 | `https://example.com/img.jpg` | 通过 Background Service Worker 下载，预检转码后上传       |
| 本地图片 | `images/photo.jpg`            | 选择文件夹或图片文件，URL 解码后按文件名匹配上传          |
| data:URL | `data:image/png;base64,...`   | 预检转码与体积压缩后直接上传，GIF 动图保持原二进制透传    |

处理完成后，通过 `DOMParser` 属性级精准替换 `src` 与 `data-src`（彻底避免超长 base64 正则匹配失效），默认保留失败的 `<img>` 标签供重试；仅当用户主动点击忽略未上传本地图并注入时才移除对应未上传占位。

## 图片上传技术细节

### 上传接口

```
POST /cgi-bin/filetransfer
```

此接口是微信公众号后台的内部接口，非公开 API，用于上传素材文件。

### 请求参数

#### URL Query 参数

| 参数        | 值                | 说明                          |
| ----------- | ----------------- | ----------------------------- |
| `action`    | `upload_material` | 上传操作类型                  |
| `f`         | `json`            | 返回 JSON 格式                |
| `scene`     | `8`               | 图文编辑器内图片上传场景      |
| `writetype` | `doublewrite`     | 双写模式，临时存储与素材库    |
| `groupid`   | `1`               | 分组 ID                       |
| `token`     | 从页面获取        | 登录认证令牌                  |
| `lang`      | `zh_CN`           | 语言                          |
| `ticket`    | 从页面获取        | 鉴权票据                      |
| `ticket_id` | 从页面获取        | 票据 ID，可选                 |
| `svr_time`  | 从页面获取        | 服务器时间，可选              |
| `seq`       | `Date.now()`      | 序列号，毫秒时间戳            |
| `t`         | `Math.random()`   | 随机数，防缓存                |

#### FormData 字段

微信公众号编辑器基于百度 WebUploader，要求 FormData 包含以下字段：

| 字段               | 示例值                | 说明                       |
| ------------------ | --------------------- | -------------------------- |
| `id`               | `WU_FILE_0`           | 文件唯一标识               |
| `name`             | `upload_12345.png`    | 文件名                     |
| `type`             | `image/png`           | MIME 类型                  |
| `lastModifiedDate` | `Wed May 28 2026 ...` | 最后修改时间               |
| `size`             | `218039`              | 文件大小，单位字节         |
| `file`             | binary                | 文件二进制数据             |

### 认证参数获取

认证参数在页面主上下文中依次从 `window.wx.data`、`window.wx.commonData.data`、`window.cgiData` 读取，若仍缺 `token`，则从当前页面 URL 的 `?token=xxx` 参数中获取。

### 响应结构

上传成功时返回：

```json
{
  "base_resp": { "ret": 0, "err_msg": "ok" },
  "content": "10000519",
  "cdn_url": "https://mmbiz.qpic.cn/sz_mmbiz_jpg/xxx/0?wx_fmt=jpeg&from=appmsg",
  "type": "image",
  "location": "bizfile"
}
```

| 字段            | 说明                                        |
| --------------- | ------------------------------------------- |
| `base_resp.ret` | 返回码，`0` 表示成功，`200002` 表示参数无效 |
| `content`       | 素材内容数字 ID                             |
| `cdn_url`       | CDN 地址，用于替换 HTML 中的 `img src`      |
| `type`          | 文件类型                                    |
| `location`      | 存储位置                                    |

**注意：** 仅当 `base_resp.ret === 0` 且 `cdn_url` 为合法 `http/https` 地址时判定成功，绝不将纯数字 `content` 当作图片链接。

### 脚本注入方式

上传函数通过 Chrome Extension API 注入到页面主上下文执行：

```javascript
chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: uploadImageInPageContext,
    args: [dataUrl, mimeType]
});
```

使用 `world: 'MAIN'` 的原因：
- 需要访问页面全局对象获取认证参数
- XHR 请求需要携带页面的 cookie 和 session
- 同源请求不需要额外处理 CORS

远程图片下载在 Background Service Worker 中通过 `fetch` 完成，不受 CORS 限制。

## 项目结构

```
html2article-mpwx/
├── manifest.json        # 扩展清单，MV3，启用 sidePanel 与 storage
├── background.js        # 启用侧边栏行为与后台下载远程图片
├── css-inline.js        # 整页清洗与 CSS 内联器，兼容 SVG 图形样式
├── image-handler.js     # 图片去重分类、DOM 属性替换、批量导出、转码压缩
├── popup.html           # 右侧常驻边栏 UI、批量工具栏与大图预览弹层
├── popup.js             # 状态机、会话持久、缩略图、上传队列与原生 DOM 注入
└── icons/               # 扩展图标
```

## 注意事项

- 扩展仅在 `mp.weixin.qq.com` 已登录的图文编辑页面生效
- 微信公众号后台接口为内部接口，可能随版本更新变化参数格式
- 注入时会清除普通段落的 `text-indent` 样式与段首多余空白，但跳过 `<svg>` 内部节点
- 代码内联 `<svg>` 及其 SMIL 动画不会被本插件转成图片或改写，保存草稿时仍受平台自身白名单规则约束

## 打赏

如果这个工具对你有帮助，欢迎请作者喝杯咖啡 ☕

<div align="center">
  <img src="assets/appreciation_qrcode.png" width="200" alt="打赏二维码" />
</div>

## License

[MIT](LICENSE)
