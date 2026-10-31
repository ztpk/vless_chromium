# VLESS Chromium

Расширение для браузеров на Chromium (Chrome, Edge, Brave, Яндекс, Vivaldi, Opera, Arc…), которое подключает браузер к прокси **VLESS + REALITY**, примерно как v2RayTun / v2rayN, только для браузера. Также поддерживаются XHTTP, XTLS Vision, VMess, Trojan, Shadowsocks (вкл. 2022), Hysteria2 и произвольные JSON-конфиги Xray.

<p align="center"><img src="docs/popup.png" width="300" alt="popup"> <img src="docs/options-servers.png" width="520" alt="manager"></p>

## Как это устроено

Расширение браузера не может само открыть «сырое» TCP-соединение, подделать TLS-отпечаток (uTLS) или выполнить обмен ключами X25519 для REALITY. Поэтому проект состоит из двух частей:

```
┌──────────────── Браузер ────────────────┐        ┌──── Помощник (native host) ────┐
│ вкладки ──► chrome.proxy (PAC-скрипт)    │ SOCKS5 │  Xray-core (встроен)           │      VLESS+REALITY
│                │ «SOCKS5 127.0.0.1:10808»├───────►│  socks-in :10808 ─► routing ───┼────► сервер
│                └─ DIRECT для LAN/исключ. │        │                    ├─► direct  │
│ расширение (MV3) ◄── Native Messaging ──►│◄──────►│  статистика, пинг, подписки,   │
│  popup, менеджер, service worker         │ stdio  │  QR, geo-файлы, логи           │
└──────────────────────────────────────────┘        └────────────────────────────────┘
```

* **`extension/`** — расширение Manifest V3: интерфейс, хранение серверов и подписок, генерация конфига Xray, PAC-скрипт, защита от утечек.
* **`host/`** — небольшой бинарник на Go со **встроенным официальным [Xray-core](https://github.com/XTLS/Xray-core)**. Браузер запускает его через Native Messaging только тогда, когда он нужен расширению. Когда браузер закрыт, помощник не работает. Никаких служб, автозапуска и прав администратора.

## Возможности

| | |
|---|---|
| Протоколы | VLESS (REALITY / TLS / none, XTLS Vision, VLESS encryption `mlkem768x25519plus`, REALITY `pqv` ML-DSA-65), VMess, Trojan, Shadowsocks (AEAD и 2022), Hysteria2 (+ salamander), полный JSON Xray |
| Транспорты | RAW/TCP (+ HTTP-заголовок), XHTTP (все режимы, `extra`), WebSocket, gRPC, HTTPUpgrade, mKCP |
| Импорт | ссылки `vless://` `vmess://` `trojan://` `ss://` `hysteria2://` `hy2://`, base64-списки, JSON-конфиги Xray (в т. ч. массивы, как у Marzban/Remnawave), буфер обмена, **QR-код с текущей вкладки** или из картинки |
| Подписки | автообновление, `subscription-userinfo` (трафик, срок действия), `profile-title`, `profile-update-interval`, `announce`, `support-url`, свой User-Agent. Если провайдер недоступен напрямую, подписка обновляется через прокси |
| Проверка серверов | **реальная задержка** (HTTP-запрос через сервер, как «Real delay» в v2rayN) и TCP-пинг, сортировка, выбор самого быстрого |
| Маршрутизация | пресеты «Всё через прокси», «Всё, кроме РФ», «Только заблокированное в РФ» (geosite/geoip от [runetfreedom](https://github.com/runetfreedom/russia-v2ray-rules-dat)), «Свои правила»; списки «всегда через прокси / никогда / блокировать»; правила по доменам, IP, портам, сети; блокировка рекламы |
| Сайты | переключатель «По правилам / Прокси / Напрямую» для текущего сайта в popup и в контекстном меню |
| Защита | DNS резолвится на стороне сервера (только SOCKS5, без `dnsResolve` в PAC), блокировка утечек WebRTC, отключение DNS-предзагрузки, kill switch |
| Прочее | скорость и трафик в реальном времени, таймер сессии, бейдж на кнопке, уведомления, логи Xray, горячая клавиша **Alt+Shift+V**, Mux, фрагментация TLS ClientHello, локальный HTTP-прокси и доступ из LAN для других программ, экспорт/импорт резервной копии, светлая и тёмная тема, русский и английский интерфейс |

## Установка

### 1. Расширение

1. Скачайте `vless-chromium-extension-*.zip` со страницы [Releases](https://github.com/ztpk/vless_chromium/releases) и распакуйте его. Или просто возьмите папку `extension/` из репозитория.
2. Откройте `chrome://extensions` (`edge://extensions`, `brave://extensions`, `browser://extensions` в Яндексе).
3. Включите **«Режим разработчика»** → **«Загрузить распакованное расширение»** → выберите папку.

У расширения фиксированный ID `dodglaofcfghdbelafjkjdgfehkeoikj`: он задаётся ключом в `manifest.json`, и помощник ожидает именно его.

### 2. Помощник (native host)

**Windows.** Скачайте `vless-chromium-host-windows-amd64.exe` из [Releases](https://github.com/ztpk/vless_chromium/releases) и запустите двойным щелчком. Помощник скопирует себя в `%LOCALAPPDATA%\vless-chromium` и зарегистрируется для Chrome, Chromium, Edge, Brave, Яндекс.Браузера, Vivaldi, Opera и Thorium (ключи в `HKCU`, права администратора не нужны). То же самое одной командой в PowerShell:

```powershell
irm https://raw.githubusercontent.com/ztpk/vless_chromium/main/scripts/install.ps1 | iex
```

**macOS / Linux:**

```bash
curl -fsSL https://raw.githubusercontent.com/ztpk/vless_chromium/main/scripts/install.sh | sh
```

или вручную:

```bash
chmod +x vless-chromium-host-linux-amd64 && ./vless-chromium-host-linux-amd64 install
```

Файлы ставятся в `~/.local/share/vless-chromium` (Linux) или `~/Library/Application Support/vless-chromium` (macOS). Манифест кладётся в `NativeMessagingHosts` всех найденных браузеров.

Если ID расширения другой (например, вы собрали своё), передайте его установщику: `install --extension-id <id>`. Для портативного браузера или отдельного профиля: `install --user-data-dir <папка профиля>`.

После установки откройте в расширении раздел **«Помощник»** и нажмите **«Проверить снова»**. Если помощник не находится, перезапустите браузер.

### 3. Подключение

1. Скопируйте ссылку `vless://…` или адрес подписки и нажмите в popup кнопку 📋 (импорт из буфера). Можно также зайти в менеджер → «Импорт».
2. Нажмите большую кнопку питания.

## Маршрутизация

| Режим | Что идёт через прокси | Нужны geo-файлы |
|---|---|---|
| Всё через прокси | всё, кроме LAN и списка «никогда» | нет |
| Всё, кроме РФ | всё, кроме `geosite:category-ru`, `.ru/.su/.рф`, `geoip:ru` | да |
| Только заблокированное | только `geosite:ru-blocked` и `geoip:ru-blocked` | да |
| Свои правила | только ваши правила; маршрут по умолчанию — на ваш выбор | если используются `geosite:`/`geoip:` |

Geo-файлы (`geoip.dat`, `geosite.dat`) помощник скачивает сам при первом использовании. Если GitHub недоступен, скачивание идёт через сам прокси. Источник (runetfreedom, Loyalsoldier, v2fly или свои адреса) и период автообновления настраиваются.

Списки «никогда через прокси» обрабатывает PAC-скрипт: такие сайты вообще не попадают в Xray. Всё остальное маршрутизирует Xray: пресеты, geosite/geoip, свои правила.

## Безопасность и утечки

* Браузер получает прокси в виде `SOCKS5 127.0.0.1:<порт>`, поэтому имена сайтов резолвит сервер, а не ваш провайдер. PAC-скрипт не вызывает `dnsResolve()`/`isInNet()` для доменов.
* Пока подключено, WebRTC работает в режиме `disable_non_proxied_udp` (без раскрытия реального IP), а DNS-предзагрузка отключена. После отключения всё возвращается как было.
* **Kill switch.** Если туннель упал, трафик браузера блокируется, а не идёт напрямую.
* Локальный SOCKS-порт слушает только `127.0.0.1`, пока вы сами не включите «Разрешить подключения из локальной сети».
* Расширение проксирует **только браузер**. Другие программы могут пользоваться туннелем через локальный SOCKS5/HTTP-порт, пока открыт браузер.

## Сборка из исходников

Понадобятся Go ≥ 1.26 (подтягивается автоматически через `GOTOOLCHAIN=auto`) и Node.js ≥ 20.

```bash
scripts/build.sh                    # все платформы → dist/
scripts/build.sh linux/amd64        # одна платформа
```

Тесты:

```bash
npm test                            # парсер ссылок, генератор конфигов, PAC, подписки, i18n
npm run test:go                     # Go: VLESS+REALITY end-to-end в процессе + проверка всех
                                    # сгенерированных конфигов настоящим загрузчиком Xray
npm run test:e2e                    # настоящий Chromium: расширение + помощник + локальный
                                    # REALITY-сервер; открывает сайт через туннель
```

Для geo-конфигов в Go-тестах задайте `XRAY_LOCATION_ASSET=<папка с geoip.dat и geosite.dat>`. Для e2e-теста с пресетами: `node tests/e2e/run.mjs --geo <папка> --shots <папка для скриншотов>`.

## Структура

```
extension/
  manifest.json            MV3, фиксированный key → постоянный ID
  background.js            service worker: состояние, native host, chrome.proxy, подписки, меню
  lib/links.js             разбор и сборка share-ссылок
  lib/xray.js              генерация конфига Xray (outbounds, routing, DNS, mux, fragment)
  lib/pac.js               PAC-скрипт без DNS-утечек
  lib/subscription.js      подписки: base64/ссылки/JSON Xray, заголовки провайдера
  lib/native.js            клиент Native Messaging (запрос/ответ, склейка сообщений > 1 МБ)
  popup/ options/ ui/      интерфейс
  _locales/{ru,en}/        переводы
host/
  main.go                  точка входа: режим native messaging / install / uninstall / run
  core.go                  запуск Xray, статистика трафика
  delay.go                 TCP-пинг и реальная задержка (через core.Dial без inbound)
  fetch.go qr.go geo.go    подписки, QR (gozxing), geo-файлы
  install*.go              регистрация в браузерах (Linux/macOS — файлы, Windows — реестр)
tests/                     unit, генерация фикстур, e2e (Playwright)
scripts/                   сборка и установщики
```

### Протокол помощника

Сообщения в формате JSON с 4-байтовой длиной (стандартный Native Messaging). Запросы `{id, cmd, params}`, ответы `{id, ok, result|error}`, события `{event, data}` (`stats` раз в секунду, `log`, `ping`). Команды: `hello`, `start`, `stop`, `status`, `validate`, `ping` (`tcp`/`real`), `cancel`, `fetch`, `qr_decode`, `qr_encode`, `geo_info`, `geo_update`, `logs`, `logs_clear`. Ответы больше 1 МБ режутся на фрагменты `{chunk:{id,index,total,data}}`.

Для отладки конфига без браузера: `vless-chromium-host run config.json`.

## Ограничения

* Firefox не поддерживается: у него другой API прокси.
* В Xray 26 удалены параметр `allowInsecure` и транспорт HTTP/2 (`type=h2`/`http`). Для самоподписанных сертификатов используйте `pcs` (SHA-256 сертификата), а у провайдера попросите XHTTP вместо h2. Расширение предупреждает об этом при импорте.
* Пока работает прокси, Chrome не использует QUIC/HTTP3. Для Hysteria2 это не важно: QUIC до сервера устанавливает Xray.
* Плагины Shadowsocks (SIP003) Xray не поддерживает.

## Удаление

Удалите расширение на `chrome://extensions`, затем выполните `vless-chromium-host uninstall --purge` (бинарник лежит в папке данных, см. выше).
