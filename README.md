# Fastrix

Fastrix: FPS Arena Shooter Online, браузерный шутер для телефонов и ПК под Playgama.

## Сборка под Playgama

Источник игры пока один: однофайловая версия арены, которую ведёт основная ветка
(`/mnt/project-files/shooter_builds/shooter_arena_vNN.html`). Эта папка её не правит,
а только собирает из неё архив для Playgama. Код игры переедет сюда на этапе 2 (сетевой рефакторинг).

Сборка (из корня репозитория):

    python3 -I tools/build.py /mnt/project-files/shooter_builds/<файл>.html builds/<имя>

Что делает: подключает Playgama Bridge (SDK первым в `<head>`, игра стартует только после
`bridge.initialize()` и загрузки сохранения; localStorage игры идёт в `bridge.storage` одним
ключом `fastrix_save`; пауза и звук платформы; `game_ready`; межстраничная реклама после
каждого матча; код слоя в `tools/bridge_boot.js`, `--no-bridge` выключает). Затем three.js r128 и шрифты (Bangers, Nunito, Fira Sans Extra Condensed) кладёт внутрь архива вместо
cdnjs и Google Fonts (требование 1.2.5), добавляет `<!doctype>` и `charset`,
кладёт `playgama-bridge-config.json`, если он есть, и лицензии; печатает, что
ещё не проходит модерацию. Код завершения 1, если остались загрузки из сети.

- `vendor/` — three.min.js 0.128.0 (MIT), woff2 Bangers, Nunito и Fira Sans Extra Condensed (OFL 1.1), латиница и кириллица (с v19).
- `builds/` — готовые архивы и скриншот проверки.
- План целиком: https://claude.ai/artifact/TYNxgQ7HbewTMGesd9XYZd

## Сборка под CrazyGames

    python3 -I tools/build.py --crazygames /mnt/project-files/shooter_builds/<файл>.html builds/<имя>
    node tools/cg_check.js /mnt/project-files/shooter_builds/<файл>.html     # проверка, должна быть CG CHECK PASS

Отдельная цель рядом с Playgama, сборка Playgama от неё не меняется. Вместо Playgama Bridge в `<head>` идёт
CrazyGames HTML5 SDK v3 (`https://sdk.crazygames.com/crazygames-sdk-v3.js`, единственная загрузка из сети) и
`tools/cg_bridge.js`: тот же `window.bridge`, что ждёт `bridge_boot.js`, но поверх SDK CrazyGames. Слой загрузки,
хуки игры и правила рекламы общие для обеих площадок.

- `SDK.init()` (не дольше 15 с), `loadingStart` после него, `loadingStop` на `game_ready`, когда меню уже нажимается.
- `gameplayStart` / `gameplayStop` только вокруг живого матча: не в меню, не в меню паузы, не на результатах, не во время рекламы, не на скрытой вкладке.
- Реклама (правило Ивана 28.11 и 1.12): midgame только после «Play again» перед новым матчем, новый матч ждёт конца рекламы;
  rewarded только по кнопкам игры (x2 монет и т. п.). Во время рекламы игра на паузе и без звука, клавиши не доходят до игры.
  В Basic Launch реклама CrazyGames выключена: `initInfo.launchFlow === 'basic'` или первый `adsDisabled` убирают кнопки за рекламу.
- Сохранения через Data module (аккаунт игрока на CrazyGames), если модуль выключен, то localStorage. Сейчас около 3,5 КБ из 1 МБ.
- Настройка сайта `muteAudio` глушит игру; `happytime()` при победе в матче.
- Свой полноэкранный режим выключен (у CrazyGames он свой), Esc игра не слушает (как и на Playgama).
- Только офлайн: онлайн Playgama Bridge сюда не входит (условия CrazyGames: ни чужого SDK, ни бренда).
  Заголовок страницы `Fastrix: FPS Arena Shooter`, без «Online».
- В архиве нет слова «Playgama» и файла `playgama-bridge-config.json`: сборка останавливается, если что-то осталось.
  Телеметрия игры (`bridge.analytics.send`) здесь никуда не уходит.
- Красной крови нет (CrazyGames берёт только PEGI 12). Режим брызг идёт как слизь: сборка вырезает блоки `/*FX_BLOOD{*/`,
  цвет зелёный, `--goo=purple` даёт фиолетовый; строка в настройках «Slime splash», без 18+. В версии арены без слизи
  режим вырезается целиком (`/*FX_GORE{*/`). Сборка останавливается, если осталось «Blood & gore», «Let's blood», `arenaGore` или `#e3121f`.

`tools/cg_check.js` собирает копию с тестовым крючком и гоняет её в Chromium с подменным SDK в трёх режимах:
Full Launch (реклама идёт), Basic Launch (реклама запрещена, Data module выключен) и без SDK (блокировщик рекламы).

## Сборка под Poki

    python3 -I tools/build.py --poki /mnt/project-files/shooter_builds/<файл>.html builds/<имя>
    node tools/poki_check.js /mnt/project-files/shooter_builds/<файл>.html    # проверка, должна быть POKI CHECK PASS

Третья цель рядом с Playgama и CrazyGames, их сборки от неё не меняются. В `<head>` идёт Poki SDK v2
(`https://game-cdn.poki.com/scripts/v2/poki-sdk.js`, единственная загрузка из сети) и `tools/poki_bridge.js`: тот же
`window.bridge` поверх `PokiSDK`. Правила Poki взяты из developers.poki.com (requirements-quality, sdk-html5,
external-resources-policy, content-player-safety):

- `PokiSDK.init()` (не дольше 15 с; игра грузится и при ошибке), `gameLoadingFinished` на `game_ready`.
- `gameplayStart` только после первого нажатия игрока (Poki: не при загрузке; вернувшийся игрок попадает в бой сразу,
  но событие ждёт клавишу или касание), дальше `gameplayStart` / `gameplayStop` вокруг живого матча, никогда два раза подряд
  и никогда во время рекламы.
- `commercialBreak` там же, где midgame на других площадках: после «Play again» по дороге в новый матч (правило Ивана),
  не после первого матча новичка. Показывать ли рекламу, решает Poki. `rewardedBreak` по кнопкам игры, награда только
  если Poki ответил, что ролик досмотрен. Во время рекламы игра на паузе, без звука и без клавиш.
- Кнопки за рекламу по правилам Poki: у каждой значок видео, ни одной зелёной (у «×2» на результатах фон жёлтый, как у
  остальных `.pb.ad`, тем `.pb.ad` добавлен значок видео игры).
- Esc ставит матч на паузу и снимает её (Poki этого просит; на Playgama Esc по-прежнему глушится, флаг `window.__fxKeepEsc`).
- Пробел, стрелки и колесо не прокручивают страницу Poki вокруг игры (кроме прокручиваемых панелей игры).
- Сохранения в localStorage внутри try/catch: в инкогнито без него игра играется, прогресс живёт до закрытия вкладки.
- Планшеты и телефоны получают сенсорное управление (`getDeviceInfo().category`). Свой полноэкранный режим выключен.
- Ни крови, ни слизи (Poki для всех возрастов, «visible body fluids» нельзя): блок `/*FX_GORE{*/` вырезается целиком.
- Ни слова «Playgama» или «CrazyGames», ни чужих файлов; телеметрия игры никуда не уходит, только ошибки через
  `PokiSDK.captureError` (видны в Poki for Developers).
- Пока только офлайн: `--poki` с `--mp-url` не собирается. Онлайн через наш relay станет возможен после одобрения хоста
  в Settings → CSP игры на Poki и ссылки на политику конфиденциальности внутри игры.

`tools/poki_check.js` гоняет сборку в Chromium с подменным Poki SDK в шести режимах: новичок, вернувшийся игрок
(сразу в бой), реклама идёт, Poki рекламу пропускает и блокировщик рвёт ролик, без SDK, без localStorage (инкогнито).

## Ссылка для тестеров (GitHub Pages)

Игра без Playgama (без Bridge и рекламы, сохранения в браузере): https://ikorzun.github.io/fastrix/
Обновить на новую версию (ссылка та же):

    tools/publish_pages.sh /mnt/project-files/shooter_builds/shooter_arena_vNN.html vNN

Скрипт собирает `build.py --no-bridge` и кладёт результат в ветку `gh-pages`.

## Прототип онлайна (этап 2)

`tools/mp_patch.js` + `tools/build_mp.py`: та же арена с живыми игроками. Каждый клиент
сам ведёт своего игрока; попадание решает стрелок и шлёт его жертве (`hit`), жертва применяет урон.
Состояние 15 раз в секунду, чужие игроки рисуются с задержкой 120 мс (интерполяция).
Смешанные комнаты (ревью v75): в комнате всегда 12 бойцов. Компьютерных соперников ведёт один
клиент, самый ранний в комнате из тех, кто сейчас в матче: их 11 минус число других игроков, их
состояние уходит остальным 10 раз в секунду (`bs`), попадание игрока по ним идёт хосту (`bh`).
Хост ушёл или вышел из матча — соперников подхватывает следующий, с того же места. Одиночный
дезматч держит комнату открытой, так что позже пришедший игрок входит прямо в идущий матч.
`publish_pages.sh` кладёт эту сборку в `/mp/`:

- https://ikorzun.github.io/fastrix/mp/ — комнаты Playgama Bridge (два устройства);
- https://ikorzun.github.io/fastrix/mp/?mp=local — две вкладки одного браузера, без серверов.

Не синхронизируются пока: гранаты и лазер у чужого игрока (урон проходит, анимации нет), гранаты
компьютерных соперников по другим игрокам, общий таймер матча.

Замедление времени в онлайне (решение Ивана 29.11): действует только на компьютерных соперников.
Гость шлёт своё желание в `st` (`sm`), хост берёт самое сильное в комнате и замедляет своих соперников;
сеть и чужие игроки идут в реальном времени, виньетка и звук только у нажавшего. Подсветка соперников
в онлайне 3 с (`spotDur()` ядра, иначе 3).

Общие часы: `window.netNow()` — время хоста в мс (офлайн и до первого ответа это `Date.now()`). Гость раз в 2 с
шлёт хосту `tq`, хост отвечает `ta` со своим `netNow()`; из последних 6 ответов берётся с самым коротким
круговым временем, смещение и rtt видны в `__net.clock`. Нужны всему, что считается от часов (поезд Арены).

Телеметрия (Иван 29.11 12:19, `bridge_boot.js` window.__fxT + хуки `build.py`), всё через `bridge.analytics.send`,
фиксированные имена, без текстов, адресов и id. Playgama сама шлёт сессии, game_ready, gameplay_30s/60s, рекламу, комнаты.
- `session_started` (session_n, days_since_first, days_since_last), `load_completed` (мс этапов: bridge_init, save, scripts,
  loader_gone, ready), `load_abandoned` (stage, sec) — ушёл до меню;
- воронка новичка `progression_completed` {step_id, step_index}: menu_shown, match1_started, tut_move, tut_look, tut_shoot,
  tut_jump, tut_goal, tutorial_done, first_kill, match1_completed, match2_started, match2_completed, match5_completed,
  returned_next_day (один раз на игрока; игроки до телеметрии с уровнем > 1 в воронку не идут);
- `match_started`, `match_ended`, `match_abandoned` (how: left|restart), `first_kill`, `tutorial_completed`, `level_up`,
  `chest_opened`, `meta_action` {action, coins_delta, gems_delta};
- `error_occurred` {kind: js|rej|gl|asset, phase: load|menu|match}, до 12 за сессию;
- `ad_resume_forced` {reason: timer|tap}: после рекламы пауза/звук Bridge остались включены и игра сняла их сама (1,2 с после конца рекламы на видимой странице или касание игры при паузе). Иван 29.11 18:05: зависание после Play again.
- `game_paused` {source}: матч ушёл в паузу. От хоста: platform | rate | interstitial | rewarded | hidden; из игры: hidden (вкладка скрыта), lock (мышь отпущена), key (P), button (кнопка меню), deferred (без события: кнопка меню через таймер или возрождение без захвата мыши). Потеря фокуса окна при видимой странице игру больше не останавливает (1.12).
- `performance_sample` раз в 30 с только в живом матче (контракт Playgama: fps_avg, fps_p10, перцентили кадра, кадры > 50…1000 мс,
  long tasks, память, счётчики ошибок окна). Ко всем событиям игры добавлены map, online, level, quality, device, game_version
  (`vNN+<коммит tools>`). Тест: scratchpad teltest.js (window.__fxTelTap — только для тестов).

