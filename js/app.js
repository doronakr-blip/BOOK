(function () {
  "use strict";

  // ============================================================
  // 1. 사용자 설정
  // ------------------------------------------------------------
  // 수업에서 바꿀 가능성이 있는 값은 이 CONFIG에 모았습니다.
  // 보통은 파일만 교체하면 되므로 코드를 수정할 필요가 없습니다.
  // ============================================================
  const CONFIG = {
    imageFolder: "./images/",
    audioFolder: "./audio/",
    coverTextPath: "./cover.txt",
    backCoverTextPath: "./backcover.txt",

    coverBaseName: "cover",
    backCoverBaseName: "backcover",
    bgmBaseName: "bgm",

    imageExtensions: ["jpg", "png", "jpeg", "webp"],
    // Vercel/Linux는 파일명의 대소문자를 구분합니다. 학생들이 휴대폰이나
    // 녹음 앱에서 만든 .MP3/.WAV 파일도 그대로 쓸 수 있도록 함께 찾습니다.
    audioExtensions: ["mp3", "wav", "MP3", "WAV"],

    sheetStartNumber: 1,       // 본문은 images/1.jpg부터 시작합니다.
    maxSheetsToScan: 100,      // 1~100까지 자동 탐색합니다.
    bgmVolume: 0.58,           // 0.0~1.0. 시스템 볼륨은 브라우저가 변경할 수 없습니다.
    pageAudioVolume: 1.0,      // audio/1.mp3처럼 페이지 전용 음원의 재생 음량입니다.

    turnDuration: 1100,
    cornerSize: 120,
    elevation: 180,

    // 책은 브라우저 화면 전체를 사용합니다. 이미지는 왜곡하지 않고
    // object-fit: cover와 같은 방식으로 필요한 부분만 중앙 크롭합니다.
    fillViewport: true,

    // 모바일 세로 화면에서 가로 보기 안내를 표시합니다.
    mobileLandscapeGuide: true
  };

  // ============================================================
  // 2. 화면 요소와 실행 상태
  // ============================================================
  const $book = $("#book");
  const $stage = $("#bookStage");
  const $status = $("#pageStatus");
  const $loading = $("#loading");
  const $error = $("#errorMessage");

  const $coverInfoPanel = $("#coverInfoPanel");
  const $backInfoPanel = $("#backInfoPanel");
  const $coverInfoText = $("#coverInfoText");
  const $backInfoText = $("#backInfoText");

  const audioElement = document.getElementById("bgmAudio");
  const pageAudioElement = document.getElementById("pageAudio");
  const $audioPrompt = $("#audioPrompt");
  const $audioUnlockButton = $("#audioUnlockButton");
  const $audioToggle = $("#audioToggle");
  const $localModeNotice = $("#localModeNotice");

  const $orientationGate = $("#orientationGate");
  const $orientationHelp = $("#orientationHelp");
  const $landscapeButton = $("#landscapeButton");
  const $manualRotateButton = $("#manualRotateButton");
  const $exitManualRotate = $("#exitManualRotate");

  let sheets = [];
  let coverAsset = null;
  let backCoverAsset = null;
  let bgmPath = null;
  let pageAudioPaths = new Map();
  let totalPages = 0;

  let initialized = false;
  let resizeTimer = null;
  let manualLandscape = false;

  let bgmRequested = false;
  let bgmStarted = false;
  let bgmManuallyPaused = false;
  let bgmBlocked = false;
  let bgmPlayPending = false;

  let currentPageAudioSheet = null;
  let currentPageAudioFinished = false;
  let pageAudioBlocked = false;
  let pageAudioPlayPending = false;
  let pageAudioSessionId = 0;
  let currentPageAudioCandidates = [];
  let currentPageAudioCandidateIndex = 0;

  // ============================================================
  // 3. 파일 자동 검색
  // ------------------------------------------------------------
  // 정적 웹사이트는 폴더 목록을 직접 읽을 수 없습니다. 따라서 가능한
  // 파일명을 순서대로 요청하고, 실제로 열리는 첫 파일을 사용합니다.
  // ============================================================
  function probeImage(src) {
    return new Promise((resolve) => {
      const img = new Image();
      let settled = false;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeoutId);
        resolve(result);
      };

      img.onload = () => finish({
        src,
        width: img.naturalWidth || 16,
        height: img.naturalHeight || 9
      });
      img.onerror = () => finish(null);

      const timeoutId = window.setTimeout(() => finish(null), 4000);

      // 배포 후 같은 이름의 이미지를 교체했을 때 이전 캐시가 남는 일을 줄입니다.
      img.src = src + (src.includes("?") ? "&" : "?") + "v=" + Date.now();
    });
  }

  async function findFirstImage(baseName) {
    for (const ext of CONFIG.imageExtensions) {
      const asset = await probeImage(`${CONFIG.imageFolder}${baseName}.${ext}`);
      if (asset) return asset;
    }
    return null;
  }

  async function scanSheets() {
    const found = [];

    for (let offset = 0; offset < CONFIG.maxSheetsToScan; offset += 1) {
      const sheetNumber = CONFIG.sheetStartNumber + offset;
      const asset = await findFirstImage(String(sheetNumber));

      // 본문 번호는 1, 2, 3...처럼 중간 번호 없이 연속이어야 합니다.
      if (!asset) break;

      found.push({
        ...asset,
        number: sheetNumber,
        index: offset
      });
    }

    return found;
  }

  async function readOptionalText(path) {
    // file://에서는 origin이 null이므로 fetch 요청 자체를 생략해 CORS 오류를 막습니다.
    if (window.location.protocol === "file:") return "";

    try {
      const response = await fetch(path, { cache: "no-store" });
      if (!response.ok) return "";

      const text = await response.text();
      return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
    } catch (err) {
      // file://로 직접 열면 Chrome이 보안상 TXT fetch를 막을 수 있습니다.
      // Vercel 또는 로컬 HTTP 서버에서는 정상적으로 읽힙니다.
      console.info(`${path}를 읽지 못했습니다. HTTP 서버에서 열면 표시됩니다.`, err);
      return "";
    }
  }

  function configureProtocolFeatures() {
    const isHttp = window.location.protocol === "http:" || window.location.protocol === "https:";

    // manifest는 HTTP(S)에서만 유효합니다. file://에서 연결하면 CORS 오류가 납니다.
    if (isHttp) {
      const manifest = document.createElement("link");
      manifest.rel = "manifest";
      manifest.href = "./manifest.webmanifest";
      document.head.appendChild(manifest);
      $localModeNotice.addClass("hidden");
    } else {
      $localModeNotice.removeClass("hidden");
      console.warn("START_HERE.bat 또는 Live Server로 실행하면 모든 기능을 확인할 수 있습니다.");
    }
  }

  function probeAudioMetadata(src) {
    return new Promise((resolve) => {
      const probe = new Audio();
      let settled = false;

      const cleanup = () => {
        probe.removeEventListener("loadedmetadata", onLoaded);
        probe.removeEventListener("error", onError);
        window.clearTimeout(timeoutId);
        probe.removeAttribute("src");
        probe.load();
      };

      const finish = (result) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(result);
      };

      const onLoaded = () => finish(src);
      const onError = () => finish(null);
      // 큰 나레이션이나 모바일 네트워크에서도 메타데이터가 도착할 시간을 줍니다.
      const timeoutId = window.setTimeout(() => finish(null), 6000);

      probe.preload = "metadata";
      probe.addEventListener("loadedmetadata", onLoaded, { once: true });
      probe.addEventListener("error", onError, { once: true });
      probe.src = src;
      probe.load();
    });
  }

  async function probeAudio(src) {
    // 기존 구현은 loadedmetadata가 1.8초 안에 오지 않으면 실제 MP3도 없는
    // 파일로 오판할 수 있었습니다. HTTP로 실행할 때는 파일 존재 여부를
    // HEAD 요청으로 먼저 확인하므로 음원 길이·용량·디코딩 속도에 영향받지 않습니다.
    if (window.location.protocol === "http:" || window.location.protocol === "https:") {
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const timeoutId = window.setTimeout(() => {
        if (controller) controller.abort();
      }, 5000);

      try {
        const response = await fetch(src, {
          method: "HEAD",
          cache: "no-store",
          signal: controller ? controller.signal : undefined
        });

        window.clearTimeout(timeoutId);

        if (response.ok) return src;

        // 404처럼 파일이 확실히 없는 응답은 즉시 종료합니다. HEAD를 지원하지
        // 않는 서버(405/501)에서만 아래의 오디오 메타데이터 방식으로 재확인합니다.
        if (response.status !== 405 && response.status !== 501) return null;
      } catch (err) {
        window.clearTimeout(timeoutId);
        console.info(`${src}의 HTTP 존재 확인을 완료하지 못해 오디오 판독으로 재확인합니다.`, err);
      }
    }

    // index.html을 file://로 직접 열었거나 서버가 HEAD를 막는 경우의 보조 방식입니다.
    return probeAudioMetadata(src);
  }

  async function findAudioByBaseName(baseName) {
    for (const ext of CONFIG.audioExtensions) {
      const src = `${CONFIG.audioFolder}${baseName}.${ext}`;
      const found = await probeAudio(src);
      if (found) return found;
    }
    return null;
  }

  async function findAudioCandidatesByBaseName(baseName) {
    // 우선순위 순서(MP3 → WAV → 대문자 확장자)를 유지하면서 실제로 존재하는
    // 후보를 모두 보관합니다. 첫 파일이 손상되었거나 브라우저가 해독하지 못하면
    // 다음 후보로 자동 전환할 수 있습니다.
    const found = [];

    for (const ext of CONFIG.audioExtensions) {
      const src = `${CONFIG.audioFolder}${baseName}.${ext}`;
      const path = await probeAudio(src);
      if (path) found.push(path);
    }

    return found;
  }

  async function findBgm() {
    return findAudioByBaseName(CONFIG.bgmBaseName);
  }

  async function scanPageAudioPaths(foundSheets) {
    // images/1.*과 같은 번호인 audio/1.mp3 또는 audio/1.wav를 찾습니다.
    // 각 번호는 서로 독립된 페이지 전용 음원이므로 없는 번호는 건너뜁니다.
    const entries = await Promise.all(foundSheets.map(async (sheet) => {
      const candidates = await findAudioCandidatesByBaseName(String(sheet.number));
      return candidates.length > 0 ? [sheet.number, candidates] : null;
    }));

    return new Map(entries.filter(Boolean));
  }

  // ============================================================
  // 4. 페이지 생성
  // ============================================================
  function makeImagePage(asset, className, label, sheetIndex) {
    const $page = $("<div/>", {
      class: `page image-page ${className}`,
      "aria-label": label
    });

    if (Number.isInteger(sheetIndex)) {
      $page.attr("data-sheet-index", sheetIndex);
    }

    const $image = $("<img/>", {
      class: "page-image",
      src: asset.src,
      alt: "",
      draggable: false,
      "aria-hidden": "true"
    });

    $page.append($image);
    return $page;
  }

  function makePlaceholderPage(title, text, extraClass) {
    const $page = $("<div/>", {
      class: `page placeholder-page ${extraClass || ""}`
    });
    const $inner = $("<div/>", { class: "placeholder-inner" });

    $inner.append($("<strong/>").text(title));
    $inner.append($("<span/>").text(text));
    $page.append($inner);

    return $page;
  }

  function buildPages() {
    $book.empty();

    // 1페이지는 오른쪽에 홀로 보이는 1:1 앞표지입니다.
    if (coverAsset) {
      $book.append(makeImagePage(coverAsset, "cover-page cover-front", "앞표지"));
    } else {
      $book.append(makePlaceholderPage(
        "앞표지",
        "images/cover.jpg, cover.png 또는 cover.jpeg를 넣어주세요.",
        "cover-page cover-front"
      ));
    }

    // 16:9 본문 한 장을 왼쪽/오른쪽 두 페이지로 가상 분할합니다.
    sheets.forEach((asset, index) => {
      $book.append(makeImagePage(asset, "sheet-page sheet-left", `본문 ${asset.number} - 왼쪽`, index));
      $book.append(makeImagePage(asset, "sheet-page sheet-right", `본문 ${asset.number} - 오른쪽`, index));
    });

    // 이미지가 없어도 학생이 페이지 넘김을 시험할 수 있도록 한 spread를 둡니다.
    if (sheets.length === 0) {
      $book.append(makePlaceholderPage(
        "1번 이미지가 없습니다",
        "images/1.jpg, 1.png 또는 1.jpeg를 넣으면 자동으로 교체됩니다.",
        "sheet-left"
      ));
      $book.append(makePlaceholderPage(
        "16:9 한 장 = 펼친 책 한 장",
        "이미지를 반으로 자를 필요가 없습니다.",
        "sheet-right"
      ));
    }

    // 마지막 짝수 페이지는 왼쪽에 홀로 보이는 1:1 뒷표지입니다.
    if (backCoverAsset) {
      $book.append(makeImagePage(backCoverAsset, "cover-page cover-back", "뒷표지"));
    } else {
      $book.append(makePlaceholderPage(
        "뒷표지",
        "images/backcover.jpg, backcover.png 또는 backcover.jpeg를 넣어주세요.",
        "cover-page cover-back"
      ));
    }

    totalPages = $book.children().length;
  }

  // ============================================================
  // 5. 이미지 비율 유지 + 중앙 크롭
  // ------------------------------------------------------------
  // 표지: 각 한쪽 페이지 안에서 CSS object-fit: cover로 표시합니다.
  // 본문: 두 페이지를 하나의 16:9 캔버스로 계산하여 같은 이미지를
  //       정확히 이어 붙입니다. 화면 비율이 달라도 절대 늘어나지 않습니다.
  // ============================================================
  function applySheetImageLayout() {
    if (!initialized || sheets.length === 0) return;

    const bookWidth = Math.max(2, $book.width());
    const bookHeight = Math.max(2, $book.height());
    const pageWidth = bookWidth / 2;

    sheets.forEach((asset, index) => {
      const sourceWidth = asset.width || 16;
      const sourceHeight = asset.height || 9;
      const scale = Math.max(bookWidth / sourceWidth, bookHeight / sourceHeight);

      // 1px 여유를 주어 중앙 제본부에 머리카락 같은 틈이 생기지 않게 합니다.
      const renderedWidth = Math.ceil(sourceWidth * scale) + 1;
      const renderedHeight = Math.ceil(sourceHeight * scale) + 1;
      const spreadLeft = (bookWidth - renderedWidth) / 2;
      const spreadTop = (bookHeight - renderedHeight) / 2;

      const $pages = $book.find(`.sheet-page[data-sheet-index="${index}"]`);

      $pages.each(function () {
        const $page = $(this);
        const isRightPage = $page.hasClass("sheet-right");

        $page.find(".page-image").css({
          width: `${renderedWidth}px`,
          height: `${renderedHeight}px`,
          left: `${spreadLeft - (isRightPage ? pageWidth : 0)}px`,
          top: `${spreadTop}px`
        });
      });
    });
  }

  // ============================================================
  // 6. 책 크기와 페이지 상태
  // ============================================================
  function getBookSize() {
    const stageWidth = Math.max(2, Math.round($stage.innerWidth()));
    const stageHeight = Math.max(2, Math.round($stage.innerHeight()));

    if (CONFIG.fillViewport) {
      // Turn.js가 정확히 반으로 나누도록 폭은 짝수 픽셀로 맞춥니다.
      return {
        width: Math.max(2, Math.floor(stageWidth / 2) * 2),
        height: stageHeight
      };
    }

    // 선택 사항: 책 자체를 16:9로 제한하고 싶을 때 사용하는 분기입니다.
    let width = stageWidth;
    let height = width * 9 / 16;

    if (height > stageHeight) {
      height = stageHeight;
      width = height * 16 / 9;
    }

    return {
      width: Math.max(2, Math.floor(width / 2) * 2),
      height: Math.max(2, Math.floor(height))
    };
  }

  function applyCornerSize() {
    try {
      const data = $book.data();
      if (!data || !data.pages) return;

      const responsiveSize = Math.max(
        72,
        Math.min(CONFIG.cornerSize, Math.round(Math.min($book.width() / 2, $book.height()) * 0.22))
      );

      Object.keys(data.pages).forEach((key) => {
        const $page = data.pages[key];
        if ($page && $page.data() && $page.data().f && $page.data().f.opts) {
          $page.data().f.opts.cornerSize = responsiveSize;
        }
      });
    } catch (err) {
      console.info("cornerSize 보정 생략:", err);
    }
  }

  function resizeBook() {
    if (!initialized) return;

    const size = getBookSize();
    $book.turn("size", size.width, size.height);

    // Turn.js가 페이지 폭을 갱신한 다음 이미지 위치를 다시 계산합니다.
    window.requestAnimationFrame(() => {
      applySheetImageLayout();
      applyCornerSize();
    });
  }

  function bodySheetNumberFromView(view) {
    const maxBodyPage = totalPages - 1;
    const bodyPage = view.find((pageNumber) => pageNumber >= 2 && pageNumber <= maxBodyPage);

    if (!bodyPage) return null;
    return Math.floor((bodyPage - 2) / 2) + CONFIG.sheetStartNumber;
  }

  function hideInfoPanels() {
    $coverInfoPanel.addClass("hidden").attr("aria-hidden", "true");
    $backInfoPanel.addClass("hidden").attr("aria-hidden", "true");
  }

  function updateInfoPanelsWhileTurning(targetPage) {
    // 넘겨질 페이지 뒤쪽에서 검은 stage가 드러나지 않도록,
    // 표지로 이동 중이면 앞 정보지를, 뒷표지로 이동 중이면 뒤 정보지를
    // 애니메이션 시작 시점부터 미리 보여줍니다.
    hideInfoPanels();

    if (targetPage <= 1) {
      $coverInfoPanel.removeClass("hidden").attr("aria-hidden", "false");
    } else if (targetPage >= totalPages) {
      $backInfoPanel.removeClass("hidden").attr("aria-hidden", "false");
    }
  }

  function updateInfoPanels(view) {
    const frontVisible = view.includes(1);
    const backVisible = view.includes(totalPages);

    $coverInfoPanel.toggleClass("hidden", !frontVisible).attr("aria-hidden", String(!frontVisible));
    $backInfoPanel.toggleClass("hidden", !backVisible).attr("aria-hidden", String(!backVisible));
  }

  function updateUi() {
    if (!initialized) return;

    const view = $book.turn("view");
    updateInfoPanels(view);

    if (view.includes(1)) {
      $status.text("앞표지");
    } else if (view.includes(totalPages)) {
      $status.text("뒷표지");
    } else {
      const sheetNumber = bodySheetNumberFromView(view);
      $status.text(sheetNumber ? `본문 ${sheetNumber}` : "");
    }
  }

  function nextPage() {
    if (!initialized || $book.turn("animating")) return;
    if (!$book.turn("view").includes(totalPages)) $book.turn("next");
  }

  function previousPage() {
    if (!initialized || $book.turn("animating")) return;
    if ($book.turn("page") > 1) $book.turn("previous");
  }

  // ============================================================
  // 7. 배경음악과 브라우저 자동재생 정책 대응
  // ------------------------------------------------------------
  // Chrome/Safari 등은 사용자 동작 없는 유음(unmuted) 자동재생을 막습니다.
  // 그래서 첫 표지를 넘기는 포인터/키보드 동작 안에서 play()를 호출합니다.
  // 그래도 거부되면 작은 '소리 켜기' 버튼을 보여 주어 한 번 더 해제합니다.
  // ============================================================
  function configureBgm(path) {
    bgmPath = path;
    if (!bgmPath) return;

    audioElement.src = bgmPath;
    audioElement.loop = true;
    audioElement.volume = CONFIG.bgmVolume;
    audioElement.preload = "auto";
    audioElement.load();
  }

  function updateAudioPrompt() {
    // BGM 또는 현재 페이지 전용 음원 중 하나라도 브라우저에 차단되었을 때만
    // 공통 소리 활성화 안내를 표시합니다.
    $audioPrompt.toggleClass("hidden", !(bgmBlocked || pageAudioBlocked));
  }

  function updateAudioToggle() {
    if (!bgmPath || !bgmRequested) {
      $audioToggle.addClass("hidden");
      return;
    }

    const paused = audioElement.paused;
    $audioToggle
      .removeClass("hidden")
      .toggleClass("is-paused", paused)
      .attr("aria-label", paused ? "배경음악 켜기" : "배경음악 끄기")
      .text(paused ? "♩" : "♪");
  }

  async function tryStartBgm(showPromptWhenBlocked) {
    if (!bgmPath || bgmManuallyPaused || !bgmRequested) return false;
    if (!audioElement.paused) return true;
    if (bgmPlayPending) return false;

    bgmPlayPending = true;
    try {
      audioElement.volume = CONFIG.bgmVolume;
      await audioElement.play();

      bgmStarted = true;
      bgmBlocked = false;
      updateAudioPrompt();
      updateAudioToggle();
      return true;
    } catch (err) {
      console.info("브라우저가 배경음악 자동재생을 보류했습니다.", err);

      if (showPromptWhenBlocked) {
        bgmBlocked = true;
      }

      updateAudioPrompt();
      updateAudioToggle();
      return false;
    } finally {
      bgmPlayPending = false;
    }
  }

  function requestBgmStart(showPromptWhenBlocked) {
    if (!bgmPath || bgmStarted || bgmManuallyPaused) return;

    bgmRequested = true;
    // Promise는 이벤트 흐름을 막지 않도록 의도적으로 await하지 않습니다.
    void tryStartBgm(showPromptWhenBlocked);
  }

  function sheetNumberFromTargetPage(targetPage) {
    // Turn.js 1페이지는 앞표지, 마지막 페이지는 뒷표지입니다.
    // 본문은 2·3페이지가 1번 sheet, 4·5페이지가 2번 sheet입니다.
    if (targetPage < 2 || targetPage > totalPages - 1) return null;
    return Math.floor((targetPage - 2) / 2) + CONFIG.sheetStartNumber;
  }

  function stopPageAudio() {
    // 페이지를 떠나는 순간 현재 번호 음원을 강제로 정지하고 처음으로 되감습니다.
    // 세션 번호를 올려 이전 play() Promise의 늦은 성공/실패가 새 페이지 상태를
    // 덮어쓰지 못하게 합니다.
    pageAudioSessionId += 1;
    pageAudioPlayPending = false;
    pageAudioElement.pause();

    try {
      pageAudioElement.currentTime = 0;
    } catch (err) {
      console.info("페이지 음원 재생 위치 초기화를 생략했습니다.", err);
    }

    pageAudioElement.removeAttribute("src");
    pageAudioElement.load();
    currentPageAudioSheet = null;
    currentPageAudioFinished = false;
    currentPageAudioCandidates = [];
    currentPageAudioCandidateIndex = 0;
    pageAudioBlocked = false;
    updateAudioPrompt();
  }

  function isAutoplayPolicyError(err) {
    return !!err && (err.name === "NotAllowedError" || err.name === "SecurityError");
  }

  function loadCurrentPageAudioCandidate() {
    const path = currentPageAudioCandidates[currentPageAudioCandidateIndex];
    if (!path) return false;

    pageAudioElement.src = path;
    pageAudioElement.loop = false;
    pageAudioElement.volume = CONFIG.pageAudioVolume;
    pageAudioElement.preload = "auto";
    pageAudioElement.load();
    return true;
  }

  async function tryStartCurrentPageAudio(showPromptWhenBlocked, expectedSessionId) {
    const sessionId = expectedSessionId === undefined ? pageAudioSessionId : expectedSessionId;
    if (currentPageAudioSheet === null || currentPageAudioFinished) return false;
    if (!pageAudioElement.paused) return true;
    if (pageAudioPlayPending) return false;

    pageAudioPlayPending = true;
    try {
      pageAudioElement.volume = CONFIG.pageAudioVolume;
      await pageAudioElement.play();

      // 사용자가 그 사이 다른 페이지로 이동했다면 이 완료 결과는 폐기합니다.
      if (sessionId !== pageAudioSessionId) return false;

      pageAudioBlocked = false;
      updateAudioPrompt();
      return true;
    } catch (err) {
      if (sessionId !== pageAudioSessionId) return false;

      console.info(`브라우저가 ${currentPageAudioSheet}번 페이지 음원 자동재생을 보류했습니다.`, err);

      if (isAutoplayPolicyError(err) && showPromptWhenBlocked) {
        pageAudioBlocked = true;
      } else if (!isAutoplayPolicyError(err) && currentPageAudioCandidateIndex + 1 < currentPageAudioCandidates.length) {
        // 파일 손상·지원하지 않는 코덱 등 정책 외 오류라면 다음 확장자 후보를
        // 불러옵니다. 이 재시도도 세션 번호가 같은 경우에만 수행합니다.
        currentPageAudioCandidateIndex += 1;
        pageAudioPlayPending = false;
        loadCurrentPageAudioCandidate();
        // await를 유지해야 바깥 finally가 새 후보의 pending 잠금을 너무 일찍
        // 풀지 않습니다. 빠른 연속 입력에서 중복 play()가 생기는 것을 막습니다.
        return await tryStartCurrentPageAudio(showPromptWhenBlocked, sessionId);
      } else if (!isAutoplayPolicyError(err)) {
        console.error(`${currentPageAudioSheet}번 페이지 음원을 재생할 수 없습니다. 파일 형식이나 손상 여부를 확인하세요.`, err);
      }

      updateAudioPrompt();
      return false;
    } finally {
      if (sessionId === pageAudioSessionId) pageAudioPlayPending = false;
    }
  }

  function playPageAudioForSheet(sheetNumber) {
    // 새 페이지로 이동할 때는 이전 페이지 음원을 무조건 먼저 정지합니다.
    stopPageAudio();

    const candidates = pageAudioPaths.get(sheetNumber);
    if (!candidates || candidates.length === 0) return;

    currentPageAudioSheet = sheetNumber;
    currentPageAudioFinished = false;
    currentPageAudioCandidates = candidates.slice();
    currentPageAudioCandidateIndex = 0;
    loadCurrentPageAudioCandidate();

    // Turn.js turning 이벤트는 사용자의 클릭·드래그 흐름 안에서 발생하므로
    // 이 시점에 play()를 호출해야 자동재생 허용 가능성이 가장 높습니다.
    void tryStartCurrentPageAudio(true, pageAudioSessionId);
  }

  function updatePageAudioForTargetPage(targetPage) {
    const sheetNumber = sheetNumberFromTargetPage(targetPage);

    // 앞표지, 뒷표지 또는 번호 음원이 없는 본문으로 이동해도
    // 이전 페이지 음원은 반드시 즉시 중지됩니다.
    if (sheetNumber === null) {
      stopPageAudio();
      return;
    }

    // Turn.js가 같은 펼침면에 대해 이벤트를 한 번 더 보내더라도 나레이션을
    // 처음부터 중복 재생하지 않습니다. 다른 페이지를 거쳐 돌아오면 stop에서
    // currentPageAudioSheet가 null이 되므로 정상적으로 다시 재생됩니다.
    if (sheetNumber === currentPageAudioSheet) return;

    playPageAudioForSheet(sheetNumber);
  }

  function bindAudioControls() {
    $audioUnlockButton.on("click", function () {
      bgmManuallyPaused = false;
      bgmRequested = true;
      void tryStartBgm(true);
      void tryStartCurrentPageAudio(true, pageAudioSessionId);
    });

    $audioToggle.on("click", function () {
      if (!bgmPath) return;

      if (audioElement.paused) {
        bgmManuallyPaused = false;
        bgmRequested = true;
        void tryStartBgm(true);
      } else {
        bgmManuallyPaused = true;
        bgmBlocked = false;
        audioElement.pause();
        updateAudioPrompt();
        updateAudioToggle();
      }
    });

    audioElement.addEventListener("play", function () {
      bgmBlocked = false;
      updateAudioPrompt();
      updateAudioToggle();
    });
    audioElement.addEventListener("pause", updateAudioToggle);

    pageAudioElement.addEventListener("play", function () {
      pageAudioBlocked = false;
      updateAudioPrompt();
    });

    pageAudioElement.addEventListener("ended", function () {
      // 페이지 음원은 반복하지 않고 한 번 재생한 뒤 자연스럽게 종료됩니다.
      currentPageAudioFinished = true;
      pageAudioBlocked = false;
      updateAudioPrompt();
    });

    // 첫 시도가 거부된 뒤 사용자가 화면을 다시 누르면 즉시 재시도합니다.
    document.addEventListener("pointerdown", function () {
      if (bgmRequested && !bgmManuallyPaused && audioElement.paused) {
        void tryStartBgm(false);
      }
      if (pageAudioBlocked && pageAudioElement.paused) {
        void tryStartCurrentPageAudio(false, pageAudioSessionId);
      }
    }, true);

    // 구형 iOS Safari용 보조 이벤트입니다.
    document.addEventListener("touchstart", function () {
      if (bgmRequested && !bgmManuallyPaused && audioElement.paused) {
        void tryStartBgm(false);
      }
      if (pageAudioBlocked && pageAudioElement.paused) {
        void tryStartCurrentPageAudio(false, pageAudioSessionId);
      }
    }, { capture: true, passive: true });
  }

  // ============================================================
  // 8. 모바일 가로 보기
  // ============================================================
  function isCoarsePointerDevice() {
    return !!(
      (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) ||
      navigator.maxTouchPoints > 0
    );
  }

  function isMobileLike() {
    const shortSide = Math.min(window.innerWidth || 0, window.innerHeight || 0);
    return isCoarsePointerDevice() && shortSide <= 1100;
  }

  function isPortraitViewport() {
    return window.innerHeight > window.innerWidth;
  }

  function updateOrientationGate() {
    if (!CONFIG.mobileLandscapeGuide || manualLandscape || !isMobileLike()) {
      $orientationGate.addClass("hidden");
      return;
    }

    $orientationGate.toggleClass("hidden", !isPortraitViewport());
  }

  async function requestFullscreenBestEffort() {
    const element = document.documentElement;
    const request = element.requestFullscreen || element.webkitRequestFullscreen || element.msRequestFullscreen;

    if (!request) return false;

    try {
      await request.call(element);
      return true;
    } catch (err) {
      console.info("전체 화면 요청이 거부되었습니다.", err);
      return false;
    }
  }

  async function requestLandscapeBestEffort() {
    await requestFullscreenBestEffort();

    const orientation = screen.orientation;
    if (!orientation || typeof orientation.lock !== "function") return false;

    try {
      await orientation.lock("landscape");
      return true;
    } catch (err) {
      console.info("가로 방향 고정 요청이 거부되었습니다.", err);
      return false;
    }
  }

  function enableManualLandscape() {
    manualLandscape = true;
    document.body.classList.add("manual-landscape");
    $orientationGate.addClass("hidden");
    $exitManualRotate.removeClass("hidden");

    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resizeBook, 80);
  }

  function disableManualLandscape() {
    manualLandscape = false;
    document.body.classList.remove("manual-landscape");
    $exitManualRotate.addClass("hidden");
    updateOrientationGate();

    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resizeBook, 80);
  }

  function bindOrientationControls() {
    $landscapeButton.on("click", async function () {
      $landscapeButton.prop("disabled", true).text("가로 화면 전환 중…");
      $orientationHelp.text("브라우저에 가로 화면과 전체 화면을 요청하고 있습니다.");

      const locked = await requestLandscapeBestEffort();

      window.setTimeout(function () {
        $landscapeButton.prop("disabled", false).text("가로 화면으로 보기");
        updateOrientationGate();

        if (locked || !isPortraitViewport()) {
          $orientationHelp.text("가로 화면으로 전환되었습니다.");
        } else {
          $orientationHelp.text("브라우저가 자동 회전을 허용하지 않았습니다. 기기를 직접 가로로 돌리거나 ‘강제 가로 보기’를 누르세요.");
        }
      }, 220);
    });

    $manualRotateButton.on("click", enableManualLandscape);
    $exitManualRotate.on("click", disableManualLandscape);
  }

  // ============================================================
  // 9. 키보드·마우스·터치 보조 조작
  // ============================================================
  function bindExtraControls() {
    $(document).on("keydown", function (event) {
      if (event.key === "ArrowRight" || event.key === "PageDown" || event.key === " ") {
        event.preventDefault();

        // 키보드 입력 자체가 사용자 동작이므로 이 순간 재생을 요청합니다.
        if ($book.turn("view").includes(1)) requestBgmStart(false);
        nextPage();
      } else if (event.key === "ArrowLeft" || event.key === "PageUp") {
        event.preventDefault();
        previousPage();
      } else if (event.key === "Home") {
        event.preventDefault();
        $book.turn("page", 1);
      } else if (event.key === "End") {
        event.preventDefault();
        requestBgmStart(false);
        $book.turn("page", totalPages);
      } else if (event.key === "Escape" && manualLandscape) {
        disableManualLandscape();
      }
    });

    // Turn.js의 드래그가 시작되는 사용자 동작 안에서 음악 재생을 먼저 요청합니다.
    $book[0].addEventListener("pointerdown", function () {
      if ($book.turn("view").includes(1)) requestBgmStart(false);
    }, true);

    // 터치가 있는 Windows 장치에서 Turn.js가 마우스 클릭을 놓치는 경우의 보조 처리입니다.
    if ($.isTouch && window.PointerEvent) {
      $book[0].addEventListener("pointerup", function (event) {
        if (event.pointerType !== "mouse") return;

        const rect = $book[0].getBoundingClientRect();
        const x = event.clientX - rect.left;
        const y = event.clientY - rect.top;
        const zone = Math.max(80, Math.min(rect.width / 2, rect.height) * 0.18);

        if (y < rect.height - zone) return;

        if (x >= rect.width - zone) nextPage();
        else if (x <= zone) previousPage();
      });
    }

    $(window).on("resize orientationchange", function () {
      updateOrientationGate();
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(resizeBook, 80);
    });

    if (screen.orientation && typeof screen.orientation.addEventListener === "function") {
      screen.orientation.addEventListener("change", function () {
        updateOrientationGate();
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(resizeBook, 80);
      });
    }
  }

  // ============================================================
  // 10. Turn.js 초기화
  // ============================================================
  function initializeTurnJs() {
    const size = getBookSize();

    $book.addClass("ready").turn({
      width: size.width,
      height: size.height,
      display: "double",
      page: 1,
      duration: CONFIG.turnDuration,
      gradients: true,
      acceleration: true,
      // false여야 첫 표지는 오른쪽, 뒷표지는 왼쪽에 고정되고
      // 반대쪽 빈 페이지에 cover.txt/backcover.txt를 정확히 배치할 수 있습니다.
      autoCenter: false,
      turnCorners: "bl,br",
      elevation: CONFIG.elevation,
      when: {
        start: function () {
          applyCornerSize();
        },
        turning: function (_event, targetPage) {
          updateInfoPanelsWhileTurning(targetPage);
          updatePageAudioForTargetPage(targetPage);

          // 앞표지를 벗어나는 최초 페이지 넘김일 때 BGM을 시작합니다.
          if (targetPage > 1) requestBgmStart(false);
        },
        turned: function (_event, _page, view) {
          applyCornerSize();
          applySheetImageLayout();
          updateInfoPanels(view);
          updateUi();

          // 애니메이션이 끝난 뒤 실제 펼침면과 오디오 상태를 한 번 더 대조합니다.
          // 빠른 연속 넘김이나 브라우저 프레임 지연이 있어도 잘못된 번호가
          // 남아 재생되는 것을 방지합니다.
          const visibleSheet = bodySheetNumberFromView(view);
          if (visibleSheet === null) {
            if (currentPageAudioSheet !== null) stopPageAudio();
          } else if (visibleSheet !== currentPageAudioSheet) {
            playPageAudioForSheet(visibleSheet);
          }

          // 애니메이션 뒤에도 재생되지 않았다면 차단 안내를 노출합니다.
          if (!view.includes(1) && bgmPath && !bgmStarted && !bgmManuallyPaused) {
            requestBgmStart(true);
          }
        },
        end: function (_event, _pageObject, turned) {
          // 사용자가 종이를 조금 끌었다가 원래 자리로 놓아 넘김이 취소된 경우,
          // turning 도중 바뀌었을 수 있는 오디오를 현재 실제 펼침면으로 복구합니다.
          if (turned) return;

          const view = $book.turn("view");
          const visibleSheet = bodySheetNumberFromView(view);

          if (visibleSheet === null) {
            if (currentPageAudioSheet !== null) stopPageAudio();
          } else if (visibleSheet !== currentPageAudioSheet) {
            playPageAudioForSheet(visibleSheet);
          }
        }
      }
    });

    initialized = true;
    applyCornerSize();
    applySheetImageLayout();
    bindExtraControls();
    updateUi();
  }

  // ============================================================
  // 11. 앱 시작
  // ============================================================
  function showFatalError(err) {
    console.error(err);
    $loading.addClass("hidden");
    $error.empty().removeClass("hidden");
    $error.append($("<strong/>").text("동화책을 열 수 없습니다."));
    $error.append($("<span/>").text(String(err.message || err)));
    $error.append($("<span/>").text("ZIP 안의 폴더 구조를 그대로 유지했는지 확인해주세요."));
    $status.text("오류");
  }

  async function start() {
    try {
      configureProtocolFeatures();
      bindOrientationControls();
      bindAudioControls();
      updateOrientationGate();

      if (typeof window.jQuery === "undefined") {
        throw new Error("jQuery를 불러오지 못했습니다.");
      }
      if (typeof $.fn.turn !== "function") {
        throw new Error("Turn.js를 불러오지 못했습니다.");
      }

      const [front, back, foundSheets, coverText, backText, foundBgm] = await Promise.all([
        findFirstImage(CONFIG.coverBaseName),
        findFirstImage(CONFIG.backCoverBaseName),
        scanSheets(),
        readOptionalText(CONFIG.coverTextPath),
        readOptionalText(CONFIG.backCoverTextPath),
        findBgm()
      ]);

      coverAsset = front;
      backCoverAsset = back;
      sheets = foundSheets;
      pageAudioPaths = await scanPageAudioPaths(foundSheets);

      // .text()를 사용하므로 TXT 안의 HTML/스크립트는 실행되지 않습니다.
      $coverInfoText.text(coverText);
      $backInfoText.text(backText);
      configureBgm(foundBgm);

      buildPages();
      $loading.addClass("hidden");
      initializeTurnJs();

      const missing = [];
      if (!coverAsset) missing.push("cover 이미지");
      if (!backCoverAsset) missing.push("backcover 이미지");
      if (sheets.length === 0) missing.push("1번 본문 이미지");
      if (!bgmPath) missing.push("bgm 음원(선택 사항)");
      if (missing.length > 0) console.info("없는 선택/필수 파일:", missing.join(", "));
      if (pageAudioPaths.size > 0) {
        console.info("페이지 전용 음원:", Array.from(pageAudioPaths.keys()).join(", "));
      }
    } catch (err) {
      showFatalError(err);
    }
  }

  $(start);
})();
