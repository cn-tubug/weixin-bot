# 微信 Bot 管理系统 - Linux 部署教程

## 目录

1. [环境要求](#环境要求)
2. [安装 Node.js 和 pnpm](#安装-nodejs-和-pnpm)
3. [获取项目代码](#获取项目代码)
4. [安装依赖](#安装依赖)
5. [配置 Meoo Cloud](#配置-meoo-cloud)
6. [执行数据库迁移](#执行数据库迁移)
7. [部署 Edge Functions](#部署-edge-functions)
8. [构建前端](#构建前端)
9. [配置 Nginx 反向代理](#配置-nginx-反向代理)
10. [配置 SSL 证书](#配置-ssl-证书)
11. [启动服务](#启动服务)
12. [创建管理员账号](#创建管理员账号)
13. [日常维护](#日常维护)
14. [故障排查](#故障排查)

---

## 环境要求

- **操作系统**: Ubuntu 20.04+ / Debian 11+ / CentOS 8+ / AlmaLinux 9+
- **Node.js**: v20.x 或更高版本
- **pnpm**: v9.x 或更高版本
- **Nginx**: 用于反向代理（可选，生产环境推荐）
- **Git**: 用于拉取代码
- **内存**: 最低 1GB，推荐 2GB+
- **磁盘**: 至少 5GB 可用空间

---

## 安装 Node.js 和 pnpm

### Ubuntu/Debian

```bash
# 安装 Node.js 20.x
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs

# 验证安装
node -v  # 应显示 v20.x.x
npm -v   # 应显示 10.x.x

# 安装 pnpm
npm install -g pnpm@latest
pnpm -v  # 应显示 9.x.x
```

### CentOS/AlmaLinux/RHEL

```bash
# 安装 Node.js 20.x
curl -fsSL https://rpm.nodesource.com/setup_20.x | sudo bash -
sudo yum install -y nodejs

# 验证安装
node -v
npm -v

# 安装 pnpm
npm install -g pnpm@latest
pnpm -v
```

---

## 获取项目代码

```bash
# 创建项目目录
mkdir -p /opt/weixin-bot
cd /opt/weixin-bot

# 克隆代码（替换为你的仓库地址）
git clone <你的仓库地址> .

# 或者如果你是从 Meoo 平台下载的压缩包
# unzip project.zip -d /opt/weixin-bot
# cd /opt/weixin-bot
```

---

## 安装依赖

```bash
cd /opt/weixin-bot

# 安装所有依赖
pnpm install

# 验证安装成功
ls node_modules  # 应该能看到大量文件夹
```

---

## 配置 Meoo Cloud

本项目使用 Meoo Cloud（基于 Supabase）作为后端服务。你需要先在 Meoo 平台开通云服务。

### 步骤 1: 初始化云服务

```bash
# 在项目根目录执行
meoo-cli cloud init -d "微信Bot管理系统"
```

执行后会提示确认，按提示操作即可。初始化完成后会自动生成：
- `src/supabase/client.ts` - Supabase 客户端配置
- `src/supabase/types.ts` - 数据库类型定义

### 步骤 2: 记录关键信息

初始化成功后，记下以下信息（后续配置需要）：
- Supabase URL
- Anon Key
- Service Role Key

这些信息可以在 Meoo 平台的云服务面板中找到。

---

## 执行数据库迁移

项目包含 4 个数据库表，需要依次执行迁移脚本。

```bash
# 查看迁移文件
ls migrations/

# 依次执行每个迁移文件
meoo-cli cloud migrate --file migrations/20260807_125646_create_profiles_table.sql \
  --name "create_profiles_table" \
  --changes "创建用户资料表"

meoo-cli cloud migrate --file migrations/20260807_125654_create_user_roles_table.sql \
  --name "create_user_roles_table" \
  --changes "创建用户角色表"

meoo-cli cloud migrate --file migrations/20260807_125703_create_bot_personas_table.sql \
  --name "create_bot_personas_table" \
  --changes "创建Bot人设表"

meoo-cli cloud migrate --file migrations/20260807_125713_create_bot_api_configs_table.sql \
  --name "create_bot_api_configs_table" \
  --changes "创建API配置表"
```

### 验证迁移成功

```bash
meoo-cli cloud tables
```

应该能看到 4 个表：`profiles`、`user_roles`、`bot_personas`、`bot_api_configs`。

---

## 部署 Edge Functions

项目包含两个 Edge Function，需要分别部署。

### 部署 weixin-bot

```bash
meoo-cli cloud deploy-function --name weixin-bot
```

### 部署 bot-config

```bash
meoo-cli cloud deploy-function --name bot-config
```

### 验证部署成功

```bash
meoo-cli cloud list-functions
```

应该能看到两个函数都处于 `READY` 状态。

---

## 构建前端

```bash
cd /opt/weixin-bot

# 执行生产构建
pnpm run build

# 构建产物在 dist/ 目录
ls dist/
```

构建成功后，`dist/` 目录包含所有静态文件，可以用 Nginx 或其他 Web 服务器托管。

---

## 配置 Nginx 反向代理

### 安装 Nginx

```bash
# Ubuntu/Debian
sudo apt update
sudo apt install -y nginx

# CentOS/AlmaLinux
sudo yum install -y nginx
```

### 创建配置文件

```bash
sudo nano /etc/nginx/sites-available/weixin-bot
```

写入以下内容（替换 `your-domain.com` 为你的域名）：

```nginx
server {
    listen 80;
    server_name your-domain.com;

    # 前端静态文件
    root /opt/weixin-bot/dist;
    index index.html;

    # SPA 路由支持
    location / {
        try_files $uri $uri/ /index.html;
    }

    # 静态资源缓存
    location ~* \.(js|css|png|jpg|jpeg|gif|ico|svg|woff|woff2|ttf|eot)$ {
        expires 1y;
        add_header Cache-Control "public, immutable";
    }

    # Gzip 压缩
    gzip on;
    gzip_types text/plain text/css application/json application/javascript text/xml application/xml application/xml+rss text/javascript;
    gzip_min_length 1000;

    # 安全头
    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header X-XSS-Protection "1; mode=block" always;
}
```

### 启用站点

```bash
# 创建软链接
sudo ln -s /etc/nginx/sites-available/weixin-bot /etc/nginx/sites-enabled/

# 测试配置
sudo nginx -t

# 重载 Nginx
sudo systemctl reload nginx
```

---

## 配置 SSL 证书

推荐使用 Let's Encrypt 免费证书。

### 安装 Certbot

```bash
# Ubuntu/Debian
sudo apt install -y certbot python3-certbot-nginx

# CentOS/AlmaLinux
sudo yum install -y certbot python3-certbot-nginx
```

### 申请证书

```bash
sudo certbot --nginx -d your-domain.com
```

按提示操作，Certbot 会自动修改 Nginx 配置并配置自动续期。

### 验证 SSL

访问 `https://your-domain.com`，应该能看到锁图标。

---

## 启动服务

### 开发模式（测试用）

```bash
cd /opt/weixin-bot
pnpm run dev
```

服务启动在 `http://localhost:3015`。

### 生产模式（推荐）

使用 PM2 管理进程：

```bash
# 安装 PM2
npm install -g pm2

# 启动应用
cd /opt/weixin-bot
pm2 start pnpm --name "weixin-bot" -- run dev

# 设置开机自启
pm2 startup
pm2 save

# 常用命令
pm2 status          # 查看状态
pm2 logs weixin-bot # 查看日志
pm2 restart weixin-bot # 重启
pm2 stop weixin-bot    # 停止
```

---

## 创建管理员账号

首次部署后，需要手动创建管理员账号。

### 方法 1: 通过注册页面

1. 访问 `https://your-domain.com/login`
2. 点击「注册」标签
3. 输入用户名和密码（如 `admin` / `admin123456`）
4. 注册成功后登录

### 方法 2: 通过数据库直接设置

```bash
# 先注册用户（通过页面或 API）
# 然后将其设置为 admin 角色

meoo-cli cloud query --sql "
INSERT INTO user_roles (user_id, role)
SELECT id, 'admin'
FROM profiles
WHERE username = 'admin'
ON CONFLICT DO NOTHING;
"
```

### 验证管理员权限

登录后访问 `https://your-domain.com/admin`，如果能看到管理后台页面，说明权限配置成功。

---

## 日常维护

### 更新代码

```bash
cd /opt/weixin-bot

# 拉取最新代码
git pull

# 重新安装依赖（如有变更）
pnpm install

# 重新构建
pnpm run build

# 重新部署 Edge Functions（如有变更）
meoo-cli cloud deploy-function --name weixin-bot
meoo-cli cloud deploy-function --name bot-config

# 重启服务
pm2 restart weixin-bot
```

### 备份数据库

```bash
# 导出所有表数据
meoo-cli cloud query --sql "SELECT * FROM profiles" > backup_profiles.json
meoo-cli cloud query --sql "SELECT * FROM user_roles" > backup_user_roles.json
meoo-cli cloud query --sql "SELECT * FROM bot_personas" > backup_bot_personas.json
meoo-cli cloud query --sql "SELECT * FROM bot_api_configs" > backup_api_configs.json
```

### 查看日志

```bash
# 应用日志
pm2 logs weixin-bot

# Edge Function 日志
meoo-cli cloud function-logs --name weixin-bot --since 1h --limit 50
meoo-cli cloud function-logs --name bot-config --since 1h --limit 50
```

---

## 故障排查

### 问题 1: 页面空白或 404

**原因**: Nginx 配置不正确或构建失败

**解决**:
```bash
# 检查构建产物
ls -la /opt/weixin-bot/dist/index.html

# 检查 Nginx 配置
sudo nginx -t

# 查看 Nginx 错误日志
sudo tail -f /var/log/nginx/error.log
```

### 问题 2: API 调用失败 (400/401/500)

**原因**: Edge Function 未部署、JWT 验证失败或参数错误

**解决**:
```bash
# 检查函数状态
meoo-cli cloud list-functions

# 查看函数日志
meoo-cli cloud function-logs --name weixin-bot --since 15m --limit 30 --json

# 重新部署
meoo-cli cloud deploy-function --name weixin-bot
```

### 问题 3: 数据库连接失败

**原因**: Meoo Cloud 未初始化或配置错误

**解决**:
```bash
# 检查云服务状态
meoo-cli cloud status

# 重新初始化（谨慎操作）
meoo-cli cloud init -d "微信Bot管理系统"
```

### 问题 4: AI 对话返回 400 MODEL_NOT_SUPPORTED

**原因**: 使用的模型不在 API 支持列表中

**解决**:
1. 检查你在管理后台配置的 API URL 和 Key 是否正确
2. 确认该 API 支持的模型列表
3. 在前端下拉框中选择支持的模型

### 问题 5: 无法登录或注册

**原因**: Auth 服务未启用或配置错误

**解决**:
```bash
# 检查 auth 配置
meoo-cli cloud status

# 如需启用邮箱/短信验证
meoo-cli cloud enable-register-login --providers password --confirmed-provider-set
```

---

## 附录：环境变量说明

Edge Functions 使用以下环境变量（由 Meoo Cloud 自动注入，无需手动配置）：

| 变量名 | 说明 |
|--------|------|
| `SUPABASE_URL` | Supabase 项目 URL |
| `SUPABASE_ANON_KEY` | 匿名访问密钥 |
| `SUPABASE_SERVICE_ROLE_KEY` | 服务端密钥（绕过 RLS） |
| `MEOO_PROJECT_API_KEY` | Meoo AI API 密钥 |

---

## 联系支持

如遇问题无法解决，请提供以下信息：

1. 操作系统版本：`cat /etc/os-release`
2. Node.js 版本：`node -v`
3. pnpm 版本：`pnpm -v`
4. Edge Function 日志：`meoo-cli cloud function-logs --name weixin-bot --since 1h --limit 50 --json`
5. 浏览器控制台截图

---

**最后更新**: 2026-08-07
