# رفیق — راهنمای دپلوی روی Fly.io (بدون کلادفلر)

این نسخه دیگر به کلادفلر وابسته نیست. سرور با Node.js نوشته شده و روی Fly.io اجرا می‌شود.
ظاهر و رفتار برنامه (تماس، چت، فایل، پنل ادمین) همان قبلی است.

**نکته مهم:** حساب‌های کاربری و اتاق‌های قبلی که روی کلادفلر بودند منتقل نمی‌شوند. روی Fly.io دیتابیس خالی است و باید دوباره ثبت‌نام کنید.

---

## قدم ۰ — اول امنیت (حتماً)
فایل قدیمی `deploy.bat` یک توکن کلادفلر داخلش داشت. اگر روی GitHub رفته باشد، توکن لو رفته است.
1. وارد `dash.cloudflare.com/profile/api-tokens` شوید و آن توکن را **Delete** کنید.
2. اگر مخزن GitHub شما Public است، آن را **Private** کنید (Settings ← پایین صفحه ← Change visibility).

## قدم ۱ — فایل‌های GitHub را عوض کنید
مخزن: `github.com/gmnarcis-debug/refigh`

**الف) فایل‌های قدیمی را پاک کنید.** هر کدام را باز کنید، آیکن سطل زباله (Delete file) را بزنید و پایین صفحه **Commit changes** را بزنید:
- `src/worker.js`
- `wrangler.jsonc`
- `deploy.bat`
- `setup-turn.mjs`
- `deploy_log.txt` (اگر هست)

**ب) فایل‌های جدید را آپلود کنید.** این زیپ را Extract کنید. در صفحه‌ی اصلی مخزن: **Add file ← Upload files**. همه‌ی محتویات پوشه‌ی Extract شده را (شامل پوشه‌ی `public`) بکشید و رها کنید و **Commit changes** را بزنید.
بعد از آپلود، باید این‌ها در صفحه‌ی اصلی مخزن دیده شوند:
`public/` ، `server.js` ، `package.json` ، `package-lock.json` ، `Dockerfile` ، `fly.toml` ، `.dockerignore` ، `.gitignore` ، `README.md`

> اگر `package-lock.json` یا `public` آپلود نشد، دپلوی خطا می‌دهد. وجود هر دو ضروری است.

## قدم ۲ — داشبورد Fly.io (قبل از دپلوی)
در `fly.io/dashboard` برنامه‌ی `refigh` را باز کنید.

**الف) Volume بسازید (برای اینکه کاربران و فایل‌ها با هر دپلوی پاک نشوند):**
منوی **Volumes** ← **Create volume**
- Name: `data` (دقیقاً همین)
- Size: `1` گیگابایت
- Region: همان که در `fly.toml` نوشته شده (`fra` = Frankfurt). اگر منطقه‌ی دیگری انتخاب کردید، خط `primary_region` در `fly.toml` را هم همان کنید.

**ب) رمز پنل مدیریت را بگذارید:**
منوی **Secrets** ← **New Secret**
- Name: `ADMIN_PASSWORD`
- Value: یک رمز قوی (حداقل ۱۲ کاراکتر). این رمز ورود به صفحه‌ی `/admin` است.

## قدم ۳ — دپلوی
در داشبورد Fly برنامه را به همان مخزن GitHub وصل کنید و **Deploy** بزنید. (بعد از این، هر تغییری که در GitHub ذخیره کنید دوباره دپلوی می‌شود.)
دپلوی چند دقیقه طول می‌کشد. در بخش **Monitoring / Live logs** باید پیام‌های زیر را ببینید:
```
Database: /data/refigh.sqlite
Refigh is running on port 8080
```
اگر `Database: /app/data/...` و یک هشدار دیدید، یعنی Volume وصل نشده؛ قدم ۲-الف را دوباره بررسی کنید.

## قدم ۴ — تست
- `https://refigh.fly.dev/healthz` باید `ok` نشان دهد.
- `https://refigh.fly.dev/api/ice` لیست STUN را نشان می‌دهد. جلوی `"turn"` ممکن است `false` باشد (توضیح پایین).
- ثبت‌نام کنید، اتاق بسازید و با یک نفر دیگر تماس را امتحان کنید.
- `https://refigh.fly.dev/admin` با رمز قدم ۲-ب.

## دامنه‌ی refighchat.ir
1. در داشبورد Fly: **Certificates ← Add certificate** و `refighchat.ir` را بنویسید. Fly آدرس‌های IP/CNAME را نشان می‌دهد.
2. دامنه فعلاً روی nameserverهای کلادفلر است. برای حذف کامل کلادفلر، در پنل ثبت دامنه (nic.ir) nameserverها را به حالت پیش‌فرض برگردانید و در بخش DNS آنجا رکوردهایی را که Fly گفته (A و AAAA) بسازید.
3. چند ساعت صبر کنید تا گواهی HTTPS فعال شود.

## تماس روی اینترنت موبایل (TURN)
بدون TURN، تماس فقط وقتی وصل می‌شود که دو گوشی بتوانند مستقیم به هم برسند. روی اینترنت موبایل (CGNAT) ممکن است وصل نشود.
اگر سرور TURN دارید، در **Secrets** یکی از این حالت‌ها را اضافه کنید:
- `TURN_URLS` = `turn:آدرس:3478?transport=udp,turns:آدرس:5349?transport=tcp`
  همراه با `TURN_USERNAME` و `TURN_CREDENTIAL` (نام کاربری و رمز ثابت)
- یا `TURN_URLS` همراه با `TURN_SECRET` (برای coturn با `use-auth-secret`)
- یا `ICE_SERVERS_JSON` (کل لیست به صورت JSON)

بعد از تنظیم، `/api/ice` باید `"turn": true` نشان دهد.

## اجرای محلی (اختیاری)
```
npm install
ADMIN_PASSWORD=test DATA_DIR=./data node server.js
```
(Node.js نسخه ۲۲.۵ یا بالاتر لازم است.)
