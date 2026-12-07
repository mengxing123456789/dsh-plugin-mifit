# 发布：发行版与软件包

两条发布通道，脚本化、可复现。

## 1. GitHub Release（已可用）

已经发过 `v1.1.0`，附件是 92KB 的插件包。以后每次发版：

```bash
# 1) 改版本号（语义化：功能 +，修 bug 改 patch）
npm version patch --no-git-tag-version   # 或 minor / major

# 2) 跑全套测试
node --check index.js && node --check client.js
node test_profile.mjs ./client.js && node test_toast.mjs ./client.js && node test_export.mjs ./client.js

# 3) 打包（排除个人文件；等价于发行版附件的内容）
zip -r dsh-plugin-mifit-$(node -p "require('./package.json').version").zip \
  index.js client.js package.json icon.svg cordis.patch.yml config.example.json \
  README.md CHANGELOG.md LICENSE locale docs selfcheck.mjs test_*.mjs render_*.mjs

# 4) 打 tag 并推
git tag v$(node -p "require('./package.json').version")
git push origin --tags

# 5) 在 Releases 页面「Draft a new release」选 tag、贴 CHANGELOG 段落、上传 zip
```

`CHANGELOG.md` 里每个版本一段，Releases 的正文直接从那里抄，两边不会漂。

## 2. GitHub Packages（npm）

包名必须是 scope 形式，发布前把 `package.json` 的 `name` 改成 `@<你的用户名>/dsh-plugin-mifit`，并加：

```jsonc
"publishConfig": { "registry": "https://npm.pkg.github.com" }
```

然后：

```bash
# 一次性：给 token 加 write:packages 权限
#   - 用 GitHub CLI：gh auth refresh -s write:packages,read:packages
#   - 或建一个 classic PAT，勾 write:packages + repo
export NODE_AUTH_TOKEN=<有 write:packages 的 token>
npm publish --registry=https://npm.pkg.github.com
```

装包的人：

```bash
npm config set @<你的用户名>:registry https://npm.pkg.github.com
npm i @<你的用户名>/dsh-plugin-mifit --registry https://npm.pkg.github.com
```

> 本仓库当前**没有**发布 npm 包：发布用的 token 只有仓库读写权限，缺 `write:packages`（服务器返回 `403 permission_denied: The token provided does not match expected scopes`）。补上权限后按上面三条命令即可，不需要改代码。

## 3. 版本号约定

| 变更 | 版本位 | 例子 |
| --- | --- | --- |
| 破坏兼容：DSH 大版本跟进、路由字段改名 | major | 1.x → 2.0.0 |
| 新功能：新卡片、新导出、新筛选 | minor | 1.1.0 → 1.2.0 |
| 修 bug、文案、样式微调 | patch | 1.1.0 → 1.1.1 |

`package.json` 的 `engines` 同时写 Node 与 DSH 版本范围，升级 DSH 大版本时必须改区间并测试，否则宿主会拒绝加载。
