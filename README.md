# VLESS Chromium

Прокси-клиент **VLESS + REALITY** прямо внутри браузера (Яндекс Браузер, Chrome, Edge, Brave, Vivaldi, Opera) — как v2RayTun или v2rayN, но работает **только в браузере**. Игры, торренты, мессенджеры и остальные программы на компьютере не затрагиваются, а когда браузер закрыт — ничего в фоне не висит.

<p align="center">
  <a href="https://github.com/ztpk/vless_chromium/releases/latest/download/VLESS-Chromium-Setup.exe">
    <img src="https://img.shields.io/badge/Скачать_для_Windows-VLESS--Chromium--Setup.exe-6366f1?style=for-the-badge&logo=windows" alt="Скачать для Windows">
  </a>
  <a href="https://github.com/ztpk/vless_chromium/releases/latest">
    <img src="https://img.shields.io/badge/Все_релизы_(macOS_/_Linux_/_ZIP)-GitHub_Releases-24292f?style=for-the-badge&logo=github" alt="Все релизы">
  </a>
</p>

> [!IMPORTANT]
> **Это клиент, а не бесплатный VPN.** Для работы нужен свой ключ (`vless://…`, `vmess://…`, `trojan://…`, `ss://…`, `hy2://…`) или ссылка подписки от провайдера / своего сервера.

<p align="center">
  <img src="docs/popup.png" width="290" alt="Окно расширения">
  <img src="docs/options-servers.png" width="530" alt="Список серверов">
</p>

---

## Установка на Windows (3 шага, ~30 секунд)

### Шаг 1. Запусти установщик

Скачай и запусти [**`VLESS-Chromium-Setup.exe`**](https://github.com/ztpk/vless_chromium/releases/latest/download/VLESS-Chromium-Setup.exe). Права администратора не нужны — установщик сам поставит помощник (`Xray-core`), свежие списки сайтов РФ и файлы расширения в постоянную папку `%LOCALAPPDATA%\vless-chromium`, а в конце откроет её в Проводнике.

> [!NOTE]
> **Если Windows показала синее окно «Система Windows защитила ваш компьютер» (SmartScreen):**
> это нормально для бесплатных open-source программ без платной цифровой подписи Microsoft. Нажми **«Подробнее»** → **«Выполнить в любом случае»**.

### Шаг 2. Добавь расширение в браузер

1. Открой в адресной строке браузера страницу расширений:
   - **Яндекс Браузер:** `browser://extensions`
   - **Chrome:** `chrome://extensions`
   - **Edge:** `edge://extensions`
   - **Brave:** `brave://extensions`
2. В правом верхнем углу включи **«Режим разработчика»**.
3. **Перетащи мышкой** папку `extension` из открывшегося окна Проводника прямо на страницу браузера *(или нажми «Загрузить распакованное расширение» и вставь путь через `Ctrl+V` — установщик уже скопировал его в буфер)*.

### Шаг 3. Выбери режим и вставь ключ

1. Сразу откроется приветственная страница: для РФ лучше всего выбрать **«Всё, кроме РФ»** — тогда банки, Госуслуги, Ozon, Wildberries и Яндекс продолжат открываться напрямую.
2. Скопируй свою ссылку `vless://…` или адрес подписки, нажми **«Вставить из буфера»** (или иконку 📋 в окне расширения) и кликни большую кнопку включения. Готово!

> [!TIP]
> **Обновление:** расширение само раз в сутки проверяет новые релизы и покажет уведомление. Чтобы обновиться, просто запусти новый `VLESS-Chromium-Setup.exe` и перезапусти браузер — заново перетаскивать папку и переносить ключи не нужно.
>
> **Удаление:** удали расширение на странице расширений браузера, а затем удали **VLESS Chromium** через *«Параметры Windows → Приложения»* (как обычную программу).

---

## Установка на macOS и Linux

<details>
<summary><b>Показать инструкцию для macOS / Linux (и ручную установку на Windows)</b></summary>

### macOS и Linux (одна команда)

```bash
curl -fsSL https://raw.githubusercontent.com/ztpk/vless_chromium/main/scripts/install.sh | sh
```

Скрипт поставит помощник, зарегистрирует его в найденных браузерах и распакует расширение в:
- **macOS:** `~/Library/Application Support/vless-chromium/extension`
- **Linux:** `~/.local/share/vless-chromium/extension`

Дальше открой `chrome://extensions` (или `browser://extensions`), включи **«Режим разработчика»** → **«Загрузить распакованное расширение»** и выбери папку `extension`.

### Windows через PowerShell (альтернатива Setup.exe)

```powershell
irm https://raw.githubusercontent.com/ztpk/vless_chromium/main/scripts/install.ps1 | iex
```

Если после установки расширение пишет, что помощник не найден — перезапусти браузер и в разделе **«Помощник»** нажми **«Проверить снова»**.

Удаление на macOS/Linux: удали расширение в браузере и выполни `vless-chromium-host uninstall --purge`.

</details>

---

## Что умеет

- **Прокси только для браузера** — не меняет системный прокси и не ломает игры/приложения.
- **Все современные протоколы:** VLESS (REALITY / TLS / XTLS Vision / `mlkem768x25519plus` / `pqv`), XHTTP, VMess, Trojan, Shadowsocks (вкл. 2022), Hysteria2 (+ salamander) и произвольный JSON Xray.
- **Умная маршрутизация:**
  - **Всё, кроме РФ** — российские сайты (`.ru/.su/.рф`, банки, Госуслуги и списки [runetfreedom](https://github.com/runetfreedom/russia-v2ray-rules-dat)) идут напрямую, остальное через прокси.
  - **Только заблокированное в РФ** — через прокси идут только заблокированные ресурсы.
  - **Всё через прокси** — весь трафик браузера, кроме локальной сети.
  - **Свои правила** — гибкие правила по доменам, IP, портам + блокировка рекламы.
  - **Переключатель для текущего сайта** в 1 клик прямо в окне расширения и в контекстном меню (ПКМ).
- **Удобный импорт:** вставка из буфера обмена, подписки с автообновлением и счётчиком трафика/срока действия, **сканирование QR-кода прямо с текущей вкладки** или из картинки.
- **Реальная проверка скорости (Real Delay):** пингует серверы реальным HTTP-запросом, сортирует и выбирает самый быстрый.
- **Защита от утечек:** DNS резолвится на стороне сервера (без утечек провайдеру), защита WebRTC, отключение DNS-предзагрузки, kill switch.
- **Удобные мелочи:** скорость и трафик в реальном времени, горячая клавиша **Alt+Shift+V**, светлая/тёмная тема, уведомления об обновлениях, резервное копирование настроек, русский и английский интерфейс.

---

## Для разработчиков

<details>
<summary><b>Архитектура, сборка из исходников, тесты и протокол помощника</b></summary>

### Как это устроено

Расширение браузера не может само открыть «сырое» TCP-соединение, подделать TLS-отпечаток (uTLS) или выполнить обмен ключами X25519 для REALITY. Поэтому проект состоит из двух частей:

```text
┌──────────────── Браузер ────────────────┐        ┌──── Помощник (native host) ────┐
│ вкладки ──► chrome.proxy (PAC-скрипт)    │ SOCKS5 │  Xray-core (встроен)           │      VLESS+REALITY
│                │ «SOCKS5 127.0.0.1:10808»├───────►│  socks-in :10808 ─► routing ───┼────► сервер
│                └─ DIRECT для LAN/исключ. │        │                    ├─► direct  │
│ расширение (MV3) ◄── Native Messaging ──►│◄──────►│  статистика, пинг, подписки,   │
│  popup, менеджер, service worker         │ stdio  │  QR, geo-файлы, логи           │
└──────────────────────────────────────────┘        └────────────────────────────────┘
```

* **`extension/`** — расширение Manifest V3 с фиксированным ID `dodglaofcfghdbelafjkjdgfehkeoikj` (задаётся полем `key` в `manifest.json`).
* **`host/`** — бинарник на Go со встроенным официальным [Xray-core](https://github.com/XTLS/Xray-core). Запускается браузером через Native Messaging только по требованию.
* **`installer/`** — скрипт Inno Setup 6 (`setup.iss`) и иконка для сборки единого Windows-установщика.

### Сборка из исходников

Понадобятся Go ≥ 1.26 (подтягивается автоматически через `GOTOOLCHAIN=auto`) и Node.js ≥ 20.

```bash
scripts/build.sh                    # все платформы + extension.zip → dist/
scripts/build.sh linux/amd64        # одна платформа
```

Сборка Windows-установщика (требуется Inno Setup 6):

```powershell
iscc /DAppVersion=1.0.0 /DHostExe=..\dist\vless-chromium-host-windows-amd64.exe installer\setup.iss
```

### Тесты

```bash
npm test                            # парсер ссылок, генератор конфигов, PAC, подписки, обновления, i18n
npm run test:go                     # Go: VLESS+REALITY end-to-end в процессе + валидация конфигов Xray
npm run test:e2e                    # настоящий Chromium: расширение + помощник + локальный REALITY-сервер
```

Для geo-конфигов в Go-тестах задайте `XRAY_LOCATION_ASSET=<папка с geoip.dat и geosite.dat>`. Для e2e-теста с пресетами: `node tests/e2e/run.mjs --geo <папка> --shots <папка для скриншотов>`.

### Структура и протокол

```text
extension/
  manifest.json            MV3, фиксированный key → постоянный ID
  background.js            service worker: состояние, native host, chrome.proxy, подписки, обновления
  lib/links.js             разбор и сборка share-ссылок
  lib/xray.js              генерация конфига Xray (outbounds, routing, DNS, mux, fragment)
  lib/pac.js               PAC-скрипт без DNS-утечек
  lib/subscription.js      подписки: base64/ссылки/JSON Xray, заголовки провайдера
  lib/update.js            проверка обновлений через GitHub Releases
  lib/native.js            клиент Native Messaging (запрос/ответ, склейка сообщений > 1 МБ)
  popup/ options/ ui/      интерфейс
  _locales/{ru,en}/        переводы
host/
  main.go                  точка входа: native messaging / install / uninstall / run
  core.go                  запуск Xray, статистика трафика
  delay.go                 TCP-пинг и реальная задержка (через core.Dial без inbound)
  fetch.go qr.go geo.go    подписки, QR (gozxing), geo-файлы
  install*.go              регистрация в браузерах (Linux/macOS — файлы, Windows — реестр)
  winres/winres.json       ресурсы Windows (иконка и версия для go-winres)
installer/
  setup.iss                Inno Setup 6 скрипт для VLESS-Chromium-Setup.exe
  icon.ico                 многоразмерная иконка Windows
tests/                     unit, генерация фикстур, e2e (Playwright)
scripts/                   сборка, генератор иконки и установщики
```

Сообщения Native Messaging — JSON с 4-байтовой длиной: запросы `{id, cmd, params}`, ответы `{id, ok, result|error}`, события `{event, data}` (`stats`, `log`, `ping`). Для отладки конфига без браузера: `vless-chromium-host run config.json`. Для нестандартного ID расширения или портативного профиля: `vless-chromium-host install --extension-id <id> --user-data-dir <папка>`.

### Ограничения

* Firefox не поддерживается (другой API прокси).
* В Xray 26 удалены параметр `allowInsecure` и транспорт HTTP/2 (`type=h2`/`http`) — используйте `pcs` (SHA-256 сертификата) и XHTTP.
* Пока работает прокси, Chromium не использует QUIC/HTTP3 (для Hysteria2 это не важно: QUIC до сервера устанавливает Xray).
* Плагины Shadowsocks (SIP003) Xray не поддерживает.

</details>

## Лицензия

[MIT](LICENSE)
