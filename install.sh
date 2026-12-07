#!/usr/bin/env sh
# dsh-plugin-mifit 安装器（macOS / Linux 包装脚本）
#
#   ./install.sh                                  # 装到 ~/.dsh/plugins，注册默认 profile
#   ./install.sh --workspace ~/mifit-workspace --port 8788
#   ./install.sh --profile web                    # 指定 profile；--profile all 全装
#   ./install.sh --uninstall
#
# 需要 Node ≥ 20。Python ≥ 3.9 可选（没有也能装，服务拉不起来而已）。
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
command -v node >/dev/null 2>&1 || { echo "没有 Node.js，装 Node ≥ 20 后重试" >&2; exit 2; }
exec node "$here/install.mjs" "$@"
