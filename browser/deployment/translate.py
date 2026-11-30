from pathlib import Path
import json,re,os
src=Path(os.environ['NFSPU_GAME_SOURCE'])/'recon/host/web'
pairs={
'перекомпилированный код в браузере':'recompiled game running in your browser',
'Папка игры…':'Game folder…','С локального сервера':'Load from server','Загрузка…':'Loading…','Настройки':'Settings','звук игры (Web Audio)':'Game audio (Web Audio)',
'Alt+T (на Маке ⌘T): автопилот ведёт машину; ещё раз — управление обратно':'Alt+T (⌘T on Mac): enable autopilot; press again to take control',
'Alt+F (⌘F): пока ведёт автопилот, игра идёт до 8 раз быстрее (без звука)':'Alt+F (⌘F): run up to 8× faster with autopilot (muted)',
'Alt+G (⌘G): быстрая гонка на всех трассах по очереди → нокаут → выкл; автопилот сам проходит меню':'Alt+G (⌘G): quick races on all tracks → knockout → off; autopilot navigates menus',
'zip папки сохранений: SaveData, registry.txt':'ZIP of saved games: SaveData, registry.txt',
'Игра сама записывает профиль (деньги, машины, прогресс Evolution) при старте следующей гонки и при выходе exit → ok; после победы до этого момента прогресс есть только в памяти игры, перезагрузка страницы его потеряет':'The game saves your profile (money, cars and Evolution progress) when starting the next race or exiting via Exit → OK. Until then, progress is held in memory and reloading will lose it.',
'Профиль игрой ещё не записывался':'The game has not saved your profile yet',
'Скачать сохранения':'Download saves','Загрузить сохранения…':'Import saves…','Сохранения':'Saved games','Клавиши':'Controls','камера (C)':'Camera (C)','ручник (пробел)':'Handbrake (Space)','клавиатура телефона: ввести имя игрока и т. п.':'Mobile keyboard: enter your player name and other text',
'Файлы игры читаются только в этой вкладке и никуда не отправляются. Клик по картинке —\n      захват клавиатуры; мышь (или касание) — в меню. Сохранения хранятся в этом браузере (IndexedDB);\n      zip подходит к папке «~/Library/Application Support/NFS Porsche» Mac-версии.':'Game files are used in this tab and are not uploaded. Click the game to capture keyboard input; use the mouse or touch in menus. Saves are stored in this browser (IndexedDB). Exported ZIP files are compatible with the Mac version’s ~/Library/Application Support/NFS Porsche folder.',
'Запустить снова':'Restart','текст для игры':'Game text input',
'в выбранной папке нет gimme.dll: это не папка диска игры':'The selected folder has no gimme.dll. Select the game disc folder.',
'сервер не отдаёт папку игры (serve.py --disc)':'The server does not provide game files (serve.py --disc)',
'Игра запущена; файлы в фоне:':'Game running; downloading files:', ' из ':' of ',' МБ':' MB','Игра запущена; все файлы загружены':'Game running; all files downloaded',
'Браузер ещё не вернул память прошлого запуска, жду…':'Waiting for the browser to release memory from the previous session…',
'нет ':'Missing ',': соберите recon/host/web/build.sh':': build with recon/host/web/build.sh',
'страница открыта не по https и не через localhost: браузер не даст общую память. На этом Маке — ':'Shared memory requires HTTPS or localhost. On this Mac, use ',
', с другого устройства — https через tailscale serve (docs/WEB.md)':'; on another device, use HTTPS via tailscale serve (docs/WEB.md)',
'нужны заголовки COOP/COEP (страницу отдаёт serve.py)':'COOP/COEP headers are required (serve this page with serve.py)',
'Игра завершилась':'Game ended',' (код ':' (code ','Игра остановилась с ошибкой:':'The game stopped with an error:',
'Ошибка: ':'Error: ','Загрузка кода игры…':'Loading game code…','Игра запущена':'Game running',
'Профиль записан игрой:':'Profile saved by the game:','(сохранено в браузере)':'(stored in this browser)',
'Журналы гонок → компьютер с сервером:':'Race logs → server computer:', 'файл(ов)':'file(s)',
'Сохранений пока нет':'No saved games yet','Сохранения скачаны:':'Saves downloaded:',
'в архиве нет SaveData или registry.txt: это не сохранения игры':'The archive contains no SaveData or registry.txt; it is not a saved game archive',
'Сохранения загружены. Игра читает их при старте: перезагрузите страницу.':'Saves imported. The game reads them at startup: reload this page.',
'Сохранения загружены:':'Saves imported:', 'это не zip-архив':'Not a ZIP archive','повреждённый zip-архив':'Corrupt ZIP archive','неизвестное сжатие':'Unsupported compression method',
'Автопилот':'Autopilot','Ускорение':'Fast mode','Все трассы':'All tracks','быстрые гонки':'quick races','нокаут':'knockout','ведёт':'driving','выкл':'off','вкл':'on','Звук':'Sound',
'Выберите папку с содержимым диска игры (FEData, GameData, gimme.dll, setup).':'Select the game disc folder (FEData, GameData, gimme.dll, setup).'
}

# 2026-11-29: the graphics switch (original / enhanced v2, web/gpu.js) and the ?bench line
pairs.update({
'оригинальная: программный Voodoo, как в 1999-м; улучшенная v2: рисует GPU (WebGPU), разрешение экрана, сглаживание, широкий экран в гонке. Переключение перезапускает игру':
 'Original: the software Voodoo, as in 1999. Enhanced v2: drawn by the GPU (WebGPU) at your screen resolution, with anti-aliasing and a widescreen race. Switching restarts the game',
'Графика: оригинальная':'Graphics: original','Графика: улучшенная v2':'Graphics: enhanced v2',
'картинка во весь экран (Esc — выйти)':'Picture on the whole screen (Esc to leave)','Во весь экран':'Full screen',
'Переключить на оригинальную графику? Игра перезапустится.':'Switch to the original graphics? The game will restart.',
'Переключить на улучшенную графику v2 (WebGPU)? Игра перезапустится.':'Switch to the enhanced v2 graphics (WebGPU)? The game will restart.',
'Игра записывает профиль (деньги, машины, Evolution) при старте гонки и при выходе exit → ok. Чтобы не потерять последнюю гонку, сначала выйдите так из игры или скачайте сохранения. Сохранения общие для обеих график.':
 'The game saves your profile (money, cars, Evolution) when a race starts and when you leave through exit → ok. To keep your last race, leave the game that way first or download your saves. Both graphics use the same saves.',
'Перезапустить':'Restart now','Отмена':'Cancel',
'Улучшенная графика в прошлый раз не показала картинку: включена оригинальная.':'The enhanced graphics showed no picture last time: the original graphics are on.',
'Улучшенная графика недоступна в этом браузере или на этом устройстве: включена оригинальная.':'The enhanced graphics are unavailable in this browser or on this device: the original graphics are on.',
'Улучшенная графика остановилась: GPU потерян. Перезапустите страницу; можно выбрать оригинальную графику.':'The enhanced graphics stopped: the GPU was lost. Reload the page; you can choose the original graphics.',
'WebGPU недоступен в этом браузере: только оригинальная графика':'WebGPU is unavailable in this browser: original graphics only',
'Полный экран недоступен в этом браузере.':'Full screen is unavailable in this browser.',
'гонка не загрузилась':'the race did not load','Замер: ':'Benchmark: ',' кадра/с (':' fps (',' отсчётов, ':' samples, ',"|| 'браузер'":"|| 'browser'",
})
files={}
for name in ['index.html','nfs5-page.js','gpu.js']:
 text=(src/name).read_text()
 for ru,en in sorted(pairs.items(),key=lambda x:-len(x[0])):text=text.replace(ru,en)
 text=text.replace('lang="ru"','lang="en"').replace('toLocaleTimeString()','toLocaleTimeString("en-US")')
 remaining=re.findall(r'[^\n]*[А-Яа-яЁё][^\n]*',text)
 if remaining:raise RuntimeError('\n'.join(remaining))
 files[name]=text
 Path('deployment/en').mkdir(exist_ok=True)
 Path('deployment/en',name).write_text(text)
Path('deployment/english.json').write_text(json.dumps(files,ensure_ascii=False))
