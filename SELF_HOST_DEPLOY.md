# 微信 Bot 管理系统 - 自建部署教程（PostgreSQL + Node.js）

本教程指导你在 Linux 服务器上完全自建部署，**不依赖 Meoo Cloud**，使用自己的 PostgreSQL 数据库和 Node.js 后端。

---

## 架构概览

```
用户浏览器 → Nginx (443/80)
              ├── /api/*     → Node.js Express (3001)  → PostgreSQL
              └── /*         → 前端静态文件 (dist/)
```

- **前端**：Vite + React，构建后由 Nginx 托管静态文件
- **后端**：Node.js Express，提供 REST API，连接 PostgreSQL
- **数据库**：PostgreSQL 14+

---

## 一、环境准备

### 1.1 系统要求

- Linux（Ubuntu 20.04+ / CentOS 8+ / Debian 11+）
- 2GB+ 内存，10GB+ 磁盘
- root 或 sudo 权限

### 1.2 安装基础工具

```bash
# Ubuntu/Debian
sudo apt update && sudo apt install -y curl git nginx

# CentOS/RHEL
sudo dnf install -y curl git nginx
```

### 1.3 安装 Node.js 20

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs

# 验证
node -v   # v20.x.x
npm -v    # 10.x.x
```

### 1.4 安装 pnpm

```bash
npm install -g pnpm
pnpm -v   # 9.x.x
```

---

## 二、安装并配置 PostgreSQL

### 2.1 安装 PostgreSQL

```bash
# Ubuntu/Debian
sudo apt install -y postgresql postgresql-contrib

# CentOS/RHEL
sudo dnf install -y postgresql-server postgresql
sudo postgresql-setup --initdb
```

### 2.2 启动服务

```bash
sudo systemctl enable postgresql
sudo systemctl start postgresql
```

### 2.3 创建数据库和用户

```bash
sudo -u postgres psql
```

在 psql 交互界面中执行：

```sql
-- 创建专用用户（修改密码！）
CREATE USER weixin_bot WITH PASSWORD '你的强密码';

-- 创建数据库
CREATE DATABASE weixin_bot OWNER weixin_bot;

-- 授予权限
GRANT ALL PRIVILEGES ON DATABASE weixin_bot TO weixin_bot;

\q
```

### 2.4 初始化数据表

将以下 SQL 保存为 `/tmp/init_schema.sql`，然后执行：

```bash
sudo -u postgres psql -d weixin_bot -f /tmp/init_schema.sql
```

**init_schema.sql 内容：**

```sql
-- 用户资料表
CREATE TABLE IF NOT EXISTS profiles (
  id UUID PRIMARY KEY,
  username VARCHAR(100) UNIQUE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 用户凭证表（密码存储）
CREATE TABLE IF NOT EXISTS user_credentials (
  user_id UUID PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  password_hash TEXT NOT NULL
);

-- 用户角色表
CREATE TABLE IF NOT EXISTS user_roles (
  user_id UUID PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  role VARCHAR(20) NOT NULL DEFAULT 'user',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Bot 人设表
CREATE TABLE IF NOT EXISTS bot_personas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL,
  system_prompt TEXT NOT NULL,
  description TEXT DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- API 配置表
CREATE TABLE IF NOT EXISTS bot_api_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID UNIQUE NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  api_base_url TEXT NOT NULL DEFAULT 'https://api.meoo.host',
  api_key TEXT NOT NULL DEFAULT '',
  model VARCHAR(100) NOT NULL DEFAULT 'gemini-3.5-flash-thinking-high',
  max_tokens INTEGER NOT NULL DEFAULT 2048,
  temperature NUMERIC(3,2) NOT NULL DEFAULT 0.70,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 索引
CREATE INDEX IF NOT EXISTS idx_personas_user_id ON bot_personas(user_id);
CREATE INDEX IF NOT EXISTS idx_personas_active ON bot_personas(user_id, is_active);
CREATE INDEX IF NOT EXISTS idx_api_configs_user_id ON bot_api_configs(user_id);

-- 授权
GRANT ALL ON ALL TABLES IN SCHEMA public TO weixin_bot;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO weixin_bot;
```

### 2.5 创建管理员账号（可选）

如果需要预设管理员，可以用 Node.js 生成 bcrypt 哈希后插入：

```bash
# 生成密码哈希
node -e "const b=require('bcryptjs');b.hash('你的密码',10).then(h=>console.log(h))"
```

然后在 psql 中：

```sql
INSERT INTO profiles (id, username) VALUES ('替换为UUID', 'admin');
INSERT INTO user_credentials (user_id, password_hash) VALUES ('替换为UUID', '上面生成的哈希');
INSERT INTO user_roles (user_id, role) VALUES ('替换为UUID', 'admin');
```

或者启动后端后通过注册接口创建，再用 SQL 提升角色：

```sql
UPDATE user_roles SET role = 'admin' WHERE user_id = (SELECT id FROM profiles WHERE username = '你的用户名');
```

---

## 三、部署 Node.js 后端

### 3.1 上传项目文件

将整个项目上传到服务器，例如 `/opt/weixin-bot`：

```bash
# 方式一：scp 上传
scp -r ./project user@server:/opt/weixin-bot

# 方式二：git clone（如果你有自己的仓库）
cd /opt && git clone <your-repo-url> weixin-bot
```

### 3.2 安装后端依赖

```bash
cd /opt/weixin-bot/server
npm install
```

### 3.3 配置环境变量

```bash
cp .env.example .env
nano .env
```

**.env 配置说明：**

```env
# 数据库配置（与第二步创建的对应）
DB_HOST=localhost
DB_PORT=5432
DB_NAME=weixin_bot
DB_USER=weixin_bot
DB_PASSWORD=你的强密码

# JWT 密钥（务必修改为随机字符串！）
JWT_SECRET=请替换为一个长随机字符串可以用openssl_rand_hex_32生成

# 后端端口
PORT=3001

# 默认 AI API（用户可在后台自定义覆盖）
DEFAULT_AI_BASE_URL=https://api.xn--xwr.site
DEFAULT_AI_API_KEY=请填写你的AI_API_KEY
DEFAULT_AI_MODEL=gemini-3.5-flash-thinking-high
```

生成随机 JWT 密钥：

```bash
openssl rand -hex 32
```

### 3.4 测试启动

```bash
node index.js
# 应输出: Server running on port 3001
# Ctrl+C 停止
```

### 3.5 使用 PM2 守护进程

```bash
npm install -g pm2

# 启动
pm2 start index.js --name weixin-bot-api

# 设置开机自启
pm2 startup
pm2 save

# 常用命令
pm2 status          # 查看状态
pm2 logs weixin-bot-api  # 查看日志
pm2 restart weixin-bot-api  # 重启
```

---

## 四、构建并部署前端

### 4.1 安装前端依赖

```bash
cd /opt/weixin-bot
pnpm install
```

### 4.2 配置 API 地址（生产环境）

前端通过环境变量 `VITE_API_BASE` 指定后端 API 地址。

**方式一**：创建 `.env.production` 文件

```bash
echo "VITE_API_BASE=/api" > .env.production
```

> 生产环境中 Nginx 会将 `/api` 代理到后端，所以填 `/api` 即可。

**方式二**：构建时传入

```bash
VITE_API_BASE=/api pnpm run build
```

### 4.3 构建

```bash
pnpm run build
# 产物在 dist/ 目录
```

---

## 五、配置 Nginx

### 5.1 创建站点配置

```bash
sudo nano /etc/nginx/sites-available/weixin-bot
```

**Nginx 配置内容：**

```nginx
server {
    listen 80;
    server_name your-domain.com;  # 替换为你的域名或IP

    # 前端静态文件
    root /opt/weixin-bot/dist;
    index index.html;

    # API 反向代理
    location /api/ {
        proxy_pass http://127.0.0.1:3001/api/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 120s;  # AI 对话可能较慢
        proxy_send_timeout 120s;
    }

    # SPA 路由回退
    location / {
        try_files $uri $uri/ /index.html;
    }

    # 静态资源缓存
    location /assets/ {
        expires 1y;
        add_header Cache-Control "public, immutable";
    }

    # 安全头
    add_header X-Frame-Options SAMEORIGIN;
    add_header X-Content-Type-Options nosniff;
}
```

### 5.2 启用站点

```bash
sudo ln -s /etc/nginx/sites-available/weixin-bot /etc/nginx/sites-enabled/
sudo nginx -t           # 检查配置语法
sudo systemctl reload nginx
sudo systemctl enable nginx
```

### 5.3 配置 HTTPS（推荐）

```bash
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d your-domain.com
```

Certbot 会自动修改 Nginx 配置并设置自动续期。

---

## 六、防火墙配置

```bash
# UFW (Ubuntu)
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 22/tcp
sudo ufw enable

# firewalld (CentOS)
sudo firewall-cmd --permanent --add-service=http
sudo firewall-cmd --permanent --add-service=https
sudo firewall-cmd --reload
```

> **注意**：不要对外开放 3001 端口，后端只通过 Nginx 反向代理访问。

---

## 七、验证部署

### 7.1 检查服务状态

```bash
# 后端
pm2 status

# Nginx
sudo systemctl status nginx

# PostgreSQL
sudo systemctl status postgresql
```

### 7.2 测试 API

```bash
# 注册
curl -X POST http://localhost:3001/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"username":"test","password":"123456"}'

# 登录
curl -X POST http://localhost:3001/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"test","password":"123456"}'
```

### 7.3 访问前端

浏览器打开 `http://your-domain.com`（或 `https://`），应看到登录页面。

---

## 八、日常维护

### 更新代码

```bash
cd /opt/weixin-bot

# 拉取最新代码
git pull  # 或重新上传文件

# 更新后端
cd server && npm install && pm2 restart weixin-bot-api

# 更新前端
cd .. && pnpm install && pnpm run build
# Nginx 无需重启，静态文件自动生效
```

### 备份数据库

```bash
# 手动备份
pg_dump -U weixin_bot weixin_bot > /backup/weixin_bot_$(date +%Y%m%d).sql

# 定时备份（crontab）
crontab -e
# 添加：每天凌晨3点备份
0 3 * * * pg_dump -U weixin_bot weixin_bot > /backup/weixin_bot_$(date +\%Y\%m\%d).sql
```

### 查看日志

```bash
# 后端日志
pm2 logs weixin-bot-api --lines 100

# Nginx 日志
tail -f /var/log/nginx/access.log
tail -f /var/log/nginx/error.log

# PostgreSQL 日志
sudo tail -f /var/log/postgresql/postgresql-*-main.log
```

---

## 九、常见问题

### Q: 后端启动报 "connection refused"
检查 PostgreSQL 是否运行：`sudo systemctl status postgresql`
检查 `.env` 中的数据库连接信息是否正确。

### Q: 前端页面空白
确认 `pnpm run build` 成功且 `dist/index.html` 存在。
检查 Nginx 的 `root` 路径是否正确。

### Q: API 返回 404
确认 Nginx 的 `/api/` 代理配置正确，后端 PM2 进程正在运行。

### Q: AI 对话返回 400
检查数据库中该用户的 `bot_api_configs` 记录，确认 `api_base_url`、`api_key`、`model` 正确。
在后端日志中查看具体错误：`pm2 logs weixin-bot-api`。

### Q: 如何修改默认 AI 模型？
编辑 `/opt/weixin-bot/server/.env` 中的 `DEFAULT_AI_MODEL`，然后 `pm2 restart weixin-bot-api`。
或在管理后台为特定用户配置自定义 API。

### Q: 忘记密码怎么办？
```bash
# 生成新密码哈希
node -e "const b=require('bcryptjs');b.hash('新密码',10).then(h=>console.log(h))"
```
```sql
UPDATE user_credentials SET password_hash = '新哈希' 
WHERE user_id = (SELECT id FROM profiles WHERE username = '用户名');
```

---

## 十、文件结构参考

```
/opt/weixin-bot/
├── server/                 # Node.js 后端
│   ├── index.js            # Express 主文件
│   ├── package.json
│   ├── .env                # 环境变量（不要提交到 Git）
│   └── node_modules/
├── src/                    # 前端源码
├── dist/                   # 前端构建产物
├── package.json            # 前端依赖
├── vite.config.ts
└── SELF_HOST_DEPLOY.md     # 本教程
```
