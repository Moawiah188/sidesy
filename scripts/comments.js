/*
YouTube is a Single Page Application (SPA). Instead of relying on
messages from the background script (which causes race conditions),
we listen for YouTube's own `yt-navigate-finish` event to detect
page navigation and then watch for comments to become ready.
*/

const TOGGLE_BTN_ID = 'sidesy-toggle-btn';
const EXPAND_COMMENTS_BTN_ID = 'sidesy-expand-comments-btn';
const EXPAND_COMMENTS_SHORTCUT = 'Z';
const SIDEBAR_BOTTOM_PADDING = 24;
const SIDEBAR_MIN_EXPANDED_HEIGHT = 240;
const MAC_SHORTCUT_ICON_URLS = {
  command: chrome.runtime.getURL('images/shortcut-icons/cmd.svg'),
  control: chrome.runtime.getURL('images/shortcut-icons/control.svg'),
  option: chrome.runtime.getURL('images/shortcut-icons/option-icon.svg'),
  shift: chrome.runtime.getURL('images/shortcut-icons/shift.svg'),
};

// State for the current navigation
let currentObserver = null;
let detectionTimeout = null;
let detectionFrame = null;
let activeExtensionCleanup = null;
let activated = false;
let navigationGeneration = 0;
let navigationInProgress = false;
let retainedView = null;

// Listen for keyboard shortcut messages from the background script
chrome.runtime.onMessage.addListener((message) => {
  if (message.action === 'toggle-sidebar') {
    const popButton = document.getElementById(TOGGLE_BTN_ID);
    if (popButton) popButton.click();
  }
});

const ANNOUNCEMENT_TOAST_ID = 'sidesy-announcement';
const DEVELOPER_MESSAGE_TOAST_ID = 'sidesy-developer-message';
const DAY_MS = 24 * 60 * 60 * 1000;

function isMacPlatform() {
  const platform = navigator.userAgentData?.platform ?? navigator.platform;
  return /Mac|iPod|iPhone|iPad/i.test(platform);
}

function getDefaultShortcutLabel() {
  return isMacPlatform() ? '⌥S' : 'Alt\u2002+\u2002S';
}

function normalizeShortcutPart(part) {
  const normalizedPart = part.trim().toLowerCase();

  if (normalizedPart === 'command' || normalizedPart === 'cmd' || normalizedPart === 'meta') {
    return { type: 'modifier', value: 'command' };
  }

  if (normalizedPart === 'macctrl' || normalizedPart === 'ctrl' || normalizedPart === 'control') {
    return { type: 'modifier', value: 'control' };
  }

  if (normalizedPart === 'alt' || normalizedPart === 'option') {
    return { type: 'modifier', value: 'option' };
  }

  if (normalizedPart === 'shift') {
    return { type: 'modifier', value: 'shift' };
  }

  return { type: 'key', value: part.trim().toUpperCase() };
}

function parseShortcut(shortcut) {
  return shortcut
    .split('+')
    .map(normalizeShortcutPart)
    .filter(({ value }) => value.length > 0);
}

function formatShortcutText(shortcut) {
  return shortcut.replace(/\+/g, '\u2002+\u2002');
}

function createMacShortcutBadge(shortcut) {
  const shortcutBadge = document.createElement('span');
  shortcutBadge.classList.add('sidesy-tooltip-key', 'sidesy-tooltip-key-mac');

  for (const part of parseShortcut(shortcut)) {
    if (part.type === 'modifier') {
      const icon = document.createElement('span');
      icon.classList.add('sidesy-tooltip-key-icon');
      icon.style.setProperty('--sidesy-shortcut-icon', `url("${MAC_SHORTCUT_ICON_URLS[part.value]}")`);
      shortcutBadge.append(icon);
      continue;
    }

    const token = document.createElement('span');
    token.classList.add('sidesy-tooltip-key-token');
    token.textContent = part.value;
    shortcutBadge.append(token);
  }

  return shortcutBadge;
}

function createShortcutBadge(shortcut) {
  if (isMacPlatform()) {
    return createMacShortcutBadge(shortcut);
  }

  const shortcutBadge = document.createElement('span');
  shortcutBadge.classList.add('sidesy-tooltip-key');
  shortcutBadge.textContent = formatShortcutText(shortcut);
  return shortcutBadge;
}

async function getToggleShortcutInfo() {
  try {
    return await chrome.runtime.sendMessage({
      action: 'get-toggle-shortcut-info',
    });
  } catch {
    return {
      shortcut: '',
      isRegistered: false,
    };
  }
}

function isVideoPageUrl() {
  return location.pathname === '/watch' || /^\/live\/[^/]+\/?$/.test(location.pathname);
}

function isEditableTarget(target) {
  if (!(target instanceof Element)) return false;

  if (target.closest('input, textarea, select')) return true;

  const contentEditable = target.closest('[contenteditable]');
  return Boolean(
    contentEditable &&
    contentEditable.getAttribute('contenteditable')?.toLowerCase() !== 'false'
  );
}

function removeAnnouncementToast() {
  const banner = document.getElementById(ANNOUNCEMENT_TOAST_ID);
  if (banner) banner.remove();
}

function removeDeveloperMessageToast() {
  const toast = document.getElementById(DEVELOPER_MESSAGE_TOAST_ID);
  if (toast) toast.remove();
}

function cleanup({ retainView = false } = {}) {
  navigationGeneration++;
  if (currentObserver) {
    currentObserver.disconnect();
    currentObserver = null;
  }
  if (detectionTimeout !== null) {
    clearTimeout(detectionTimeout);
    detectionTimeout = null;
  }
  if (detectionFrame !== null) {
    cancelAnimationFrame(detectionFrame);
    detectionFrame = null;
  }
  if (activeExtensionCleanup) {
    activeExtensionCleanup(retainView);
    activeExtensionCleanup = null;
  }
  if (!retainView && retainedView) {
    retainedView.restore();
    retainedView = null;
  }
  activated = false;
  removeAnnouncementToast();
  removeDeveloperMessageToast();
}

function getPageElements() {
  const comments = document.getElementById('comments');
  // Never serialize the comments tree: it can contain thousands of threads.
  if (!comments || comments.hasAttribute('hidden') || !comments.firstElementChild ||
      comments.closest('ytd-watch-flexy[hidden]')) return null;
  const watch = comments.closest('ytd-watch-flexy') || document;
  const player = watch.querySelector('.video-stream.html5-main-video');
  const originalCommentsContainer = watch.querySelector('#below');
  const sidebar = watch.querySelector('#secondary-inner');
  const videoSizeButton = watch.querySelector('.ytp-size-button');
  if (!player || !originalCommentsContainer || !sidebar || !videoSizeButton) return null;
  return { commentsEl: comments, player, originalCommentsContainer, sidebar, videoSizeButton, watch };
}

function tryActivate() {
  if (activated) return true;
  if (!isVideoPageUrl()) return false;
  const elements = getPageElements();
  if (elements) {
    activateExtension(elements);
    activated = true;
    // Clean up detection mechanisms since we've activated
    if (currentObserver) {
      currentObserver.disconnect();
      currentObserver = null;
    }
    if (detectionTimeout !== null) {
      clearTimeout(detectionTimeout);
      detectionTimeout = null;
    }
    if (detectionFrame !== null) {
      cancelAnimationFrame(detectionFrame);
      detectionFrame = null;
    }
    return true;
  }
  return false;
}

function detectComments() {
  if (navigationInProgress) return;
  if (tryActivate() || currentObserver) return;

  const generation = navigationGeneration;
  // Only observe while the watch page is loading, and at most check once per
  // frame. There is no idle polling or permanent whole-page subtree observer.
  currentObserver = new MutationObserver(() => {
    if (detectionFrame !== null) return;
    detectionFrame = requestAnimationFrame(() => {
      detectionFrame = null;
      if (generation === navigationGeneration && !tryActivate()) observeLoadingPage();
    });
  });

  function observeLoadingPage() {
    currentObserver.disconnect();
    const comments = document.getElementById('comments');
    if (comments?.hasAttribute('hidden')) {
      // Disabled/lazy comments must not wake Sidesy for player, chat, or caption
      // mutations elsewhere on the page. Also notice replacement of this node.
      currentObserver.observe(comments, { attributes: true, attributeFilter: ['hidden'] });
      if (comments.parentNode) currentObserver.observe(comments.parentNode, { childList: true });
    } else {
      currentObserver.observe(document.querySelector('ytd-watch-flexy:not([hidden])') || document.body, {
        childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'],
      });
    }
  }
  observeLoadingPage();
  detectionTimeout = setTimeout(() => {
    currentObserver?.disconnect();
    currentObserver = null;
    detectionTimeout = null;
    if (detectionFrame !== null) cancelAnimationFrame(detectionFrame);
    detectionFrame = null;
  }, 30000);
}

function onNavigate() {
  navigationInProgress = false;
  const isVideoPage = isVideoPageUrl();

  cleanup({ retainView: isVideoPage });

  if (!isVideoPage) {
    removeAnnouncementToast();
    removeDeveloperMessageToast();
    return;
  }

  detectComments();
}

// YouTube fires this event when SPA navigation completes
document.addEventListener('yt-navigate-finish', onNavigate);
document.addEventListener('yt-navigate-start', () => {
  navigationInProgress = true;
  cleanup({ retainView: true });
});
// YouTube may lazily create comments after the bounded initial loading window.
document.addEventListener('yt-page-data-updated', () => {
  if (!activated && isVideoPageUrl()) detectComments();
});
document.addEventListener('scroll', () => {
  if (!activated && !currentObserver && isVideoPageUrl()) detectComments();
}, { passive: true, capture: true });
window.addEventListener('pagehide', cleanup);
window.addEventListener('pageshow', (event) => {
  if (event.persisted) onNavigate();
});

// Also handle the initial page load (e.g. direct URL paste or refresh)
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    if (isVideoPageUrl()) {
      cleanup();
      detectComments();
    }
  });
} else if (isVideoPageUrl()) {
  detectComments();
}

/*
Save current extension position locally
*/

function savePosition(position) {
  chrome.storage.local.set({ comments_placement: position });
}

function saveSidebarExpanded(isExpanded) {
  chrome.storage.local.set({ sidebar_comments_expanded: isExpanded });
}

/*
Shows a dismissable "What's New" banner inside the sidebar view
if there is a pending announcement in storage.
*/
function maybeShowAnnouncement(isDark, signal) {
  if (!isVideoPageUrl()) return;

  chrome.storage.local.get(["pending_announcement"]).then((data) => {
    if (signal.aborted || !isVideoPageUrl()) return;

    const version = data.pending_announcement;
    if (!version) return;

    const items = CONSTANTS.ANNOUNCEMENT.items;
    if (!items || items.length === 0) return;

    // Guard against duplicate injection
    if (document.getElementById(ANNOUNCEMENT_TOAST_ID)) return;

    const banner = document.createElement('div');
    banner.id = ANNOUNCEMENT_TOAST_ID;
    banner.classList.add('sidesy-announcement', isDark ? 'dark-mode' : 'light-mode');

    const titleRow = document.createElement('div');
    titleRow.classList.add('sidesy-announcement-title');

    const icon = document.createElement('img');
    icon.src = chrome.runtime.getURL('images/sidesy-128.png');
    icon.classList.add('sidesy-announcement-icon');

    const heading = document.createElement('span');
    heading.textContent = "What's New in Sidesy";

    const dismissBtn = document.createElement('button');
    dismissBtn.classList.add('sidesy-announcement-dismiss');
    dismissBtn.setAttribute('aria-label', 'Dismiss announcement');
    const dismissIcon = document.createElement('img');
    dismissIcon.src = chrome.runtime.getURL('images/close.svg');
    dismissIcon.classList.add('sidesy-announcement-dismiss-icon');
    dismissBtn.append(dismissIcon);
    dismissBtn.addEventListener('click', () => {
      chrome.storage.local.set({
        last_seen_announcement: version,
        pending_announcement: null,
      });
      banner.classList.add('sidesy-slide-out');
      banner.addEventListener('animationend', () => banner.remove(), { once: true });
    });

    titleRow.append(icon, heading, dismissBtn);

    const list = document.createElement('ul');
    list.classList.add('sidesy-announcement-list');
    const shortcutLabel = getDefaultShortcutLabel();
    
    for (const rawItem of items) {
      const item = rawItem.replace('{{TOGGLE_SHORTCUT}}', shortcutLabel);
      const li = document.createElement('li');
      const [title, ...rest] = item.split('\n');
      const titleEl = document.createElement('strong');
      titleEl.textContent = title;
      li.append(titleEl);
      if (rest.length > 0) {
        li.append(document.createElement('br'));
        li.append(document.createTextNode(rest.join(' ')));
      }
      list.append(li);
    }

    banner.append(titleRow, list);

    document.body.append(banner);
  }).catch(() => {});
}

function getDeveloperMessageConfig() {
  const config = CONSTANTS.DEVELOPER_MESSAGE;
  if (!config?.enabled) return null;
  if (!config.id || !config.title || !config.url) return null;
  if (!Array.isArray(config.bodyParagraphs) || config.bodyParagraphs.length === 0) {
    return null;
  }
  if (!Number.isFinite(config.existingUserDelayDays)) return null;
  if (!Number.isFinite(config.newUserDelayDays)) return null;
  if (!Number.isFinite(config.remindLaterDays)) return null;
  if (!Number.isFinite(config.maxReminders)) return null;
  if (!Number.isFinite(config.showDelayMs)) return null;
  return config;
}

function createDeveloperMessageState(config, now) {
  return {
    campaignId: config.id,
    firstSeenAt: now,
    dismissedAt: null,
    clickedAt: null,
    remindAfter: null,
    reminderCount: 0,
  };
}

function getDeveloperMessageState(config, rawState, now) {
  if (rawState?.campaignId === config.id && Number.isFinite(rawState.firstSeenAt)) {
    return rawState;
  }

  return createDeveloperMessageState(config, now);
}

function isDeveloperMessageEligible(config, state, installedAt, pendingAnnouncement, now) {
  if (pendingAnnouncement) return false;
  if (state.dismissedAt || state.clickedAt) return false;
  if (state.remindAfter && now < state.remindAfter) return false;

  const installTime = Number(installedAt);
  const delayDays = Number.isFinite(installTime)
    ? config.newUserDelayDays
    : config.existingUserDelayDays;
  const baseTime = Number.isFinite(installTime) ? installTime : state.firstSeenAt;
  const eligibleAt = baseTime + delayDays * DAY_MS;

  return now >= eligibleAt;
}

function dismissDeveloperMessage(toast, state, extraState = {}) {
  chrome.storage.local.set({
    developer_message_state: {
      ...state,
      ...extraState,
    },
  });

  toast.classList.add('sidesy-slide-out');
  toast.addEventListener('animationend', () => toast.remove(), { once: true });
}

function renderDeveloperMessage(isDark, config, state) {
  if (!isVideoPageUrl()) return;
  if (document.getElementById(DEVELOPER_MESSAGE_TOAST_ID)) return;
  if (document.getElementById(ANNOUNCEMENT_TOAST_ID)) return;

  const toast = document.createElement('div');
  toast.id = DEVELOPER_MESSAGE_TOAST_ID;
  toast.classList.add('sidesy-developer-message', isDark ? 'dark-mode' : 'light-mode');

  const titleRow = document.createElement('div');
  titleRow.classList.add('sidesy-developer-message-title');

  const icon = document.createElement('img');
  icon.src = chrome.runtime.getURL('images/sidesy-128.png');
  icon.classList.add('sidesy-developer-message-icon');

  const titleText = document.createElement('span');
  titleText.textContent = config.title;

  titleRow.append(icon, titleText);

  const body = document.createElement('div');
  body.classList.add('sidesy-developer-message-body');

  config.bodyParagraphs.forEach((paragraph) => {
    const text = String(paragraph).trim();
    if (!text) return;

    const bodyParagraph = document.createElement('p');
    bodyParagraph.textContent = text;
    body.append(bodyParagraph);
  });

  const actions = document.createElement('div');
  actions.classList.add('sidesy-developer-message-actions');

  const discard = document.createElement('button');
  discard.classList.add('sidesy-developer-message-discard');
  discard.textContent = config.dismissLabel;
  discard.addEventListener('click', () => {
    dismissDeveloperMessage(toast, state, { dismissedAt: Date.now() });
  });
  actions.append(discard);

  const cta = document.createElement('button');
  cta.classList.add('sidesy-developer-message-cta');
  cta.textContent = config.ctaLabel;
  cta.addEventListener('click', () => {
    dismissDeveloperMessage(toast, state, { clickedAt: Date.now() });
    window.open(config.url, '_blank', 'noopener,noreferrer');
  });

  const canRemindLater = (state.reminderCount || 0) < config.maxReminders;
  if (canRemindLater) {
    const remind = document.createElement('button');
    remind.classList.add('sidesy-developer-message-remind');
    remind.textContent = config.remindLabel;
    remind.addEventListener('click', () => {
      const now = Date.now();
      dismissDeveloperMessage(toast, state, {
        remindAfter: now + config.remindLaterDays * DAY_MS,
        reminderCount: (state.reminderCount || 0) + 1,
      });
    });
    actions.append(remind);
  }

  actions.append(cta);

  toast.append(titleRow, body, actions);
  document.body.append(toast);
}

function maybeShowDeveloperMessage(isDark, signal) {
  const config = getDeveloperMessageConfig();
  if (!config || !isVideoPageUrl()) return;

  const timeout = window.setTimeout(() => {
    if (signal.aborted || !isVideoPageUrl()) return;

    chrome.storage.local.get([
      'developer_message_state',
      'extension_installed_at',
      'pending_announcement',
    ]).then((data) => {
      if (signal.aborted || !isVideoPageUrl()) return;

      const now = Date.now();
      const state = getDeveloperMessageState(config, data.developer_message_state, now);

      if (state !== data.developer_message_state) {
        chrome.storage.local.set({ developer_message_state: state });
      }

      if (!isDeveloperMessageEligible(
        config,
        state,
        data.extension_installed_at,
        data.pending_announcement,
        now
      )) {
        return;
      }

      renderDeveloperMessage(isDark, config, state);
    }).catch(() => {});
  }, config.showDelayMs);
  signal.addEventListener('abort', () => clearTimeout(timeout), { once: true });
}

/*
Gathers info from the page, like the theme and DOM Tree.
A button is then added to the comments section to toggle between
default view and sidebar view, and event listeners are attached.
*/

function activateExtension({ commentsEl, player, originalCommentsContainer, sidebar, videoSizeButton, watch }) {
  const page = document.documentElement;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const frames = new Set();
  let layoutFrame = null;
  let positionDirty = false;
  // YouTube reuses its comments tree between videos. Retain its position across
  // watch-to-watch navigation: detaching thousands of live custom elements twice
  // per video costs far more than the controller's own work.
  const previousView = retainedView?.commentsEl === commentsEl ? retainedView : null;
  if (retainedView && !previousView) retainedView.restore();
  retainedView = null;
  const originalStyle = previousView?.originalStyle || new Map(['height'].map((property) => [property, {
    value: commentsEl.style.getPropertyValue(property),
    priority: commentsEl.style.getPropertyPriority(property),
  }]));
  const originalClasses = previousView?.originalClasses || new Map(
    ['extension-control', 'popout', 'dark-mode', 'light-mode', 'sidesy-height-expand', 'sidesy-height-collapse']
      .map((name) => [name, commentsEl.classList.contains(name)])
  );
  const originalPosition = previousView?.originalPosition || document.createComment('sidesy-original-comments-position');
  if (!previousView) commentsEl.before(originalPosition);
  else if (!originalPosition.isConnected) originalCommentsContainer.append(originalPosition);

  function nextFrame(callback) {
    const frame = requestAnimationFrame(() => {
      frames.delete(frame);
      if (!signal.aborted) callback();
    });
    frames.add(frame);
    return frame;
  }

  function isTheaterMode() {
    return watch !== document && watch.hasAttribute('theater');
  }

  const isDark = page.hasAttribute('dark');
  commentsEl.classList.add('extension-control');

  const existingHeader = commentsEl.querySelector(':scope > .comments-header');
  if (existingHeader) existingHeader.remove();

  const popButton = document.createElement('button');
  popButton.id = TOGGLE_BTN_ID;
  popButton.classList.add('comments-header-btn');
  popButton.type = 'button';

  const iconContainer = document.createElement('span');
  popButton.appendChild(iconContainer);

  const tooltip = document.createElement('span');
  tooltip.classList.add('sidesy-tooltip');
  popButton.appendChild(tooltip);

  const expandCommentsButton = document.createElement('button');
  expandCommentsButton.id = EXPAND_COMMENTS_BTN_ID;
  expandCommentsButton.classList.add('comments-header-btn', 'sidesy-expand-comments-btn');
  expandCommentsButton.type = 'button';

  const expandCommentsIcon = document.createElement('span');
  expandCommentsIcon.classList.add('sidesy-expand-comments-icon');
  expandCommentsButton.appendChild(expandCommentsIcon);

  const expandCommentsTooltip = document.createElement('span');
  expandCommentsTooltip.classList.add('sidesy-tooltip');
  expandCommentsButton.appendChild(expandCommentsTooltip);

  let isSidebarExpanded = false;
  let autoScrollOnToggle = true;
  let sidebarHeightAnimationTimeout = null;
  let renderedExpandState = null;
  let renderedTooltip = null;
  let shortcutInfo = null;

  function isSidebarMode() {
    return commentsEl.classList.contains('popout');
  }

  function syncSidebarPosition() {
    if (!isSidebarMode()) return;

    // YouTube's engagement panels (including Ask) take priority over comments.
    // Keep their container above comments even when it is initially empty/hidden,
    // so opening a panel does not depend on which feature initialized first.
    const panelContainers = Array.from(sidebar.children).filter((child) => (
      child !== commentsEl && (
        child.id === 'panels' ||
        child.matches('ytd-engagement-panel-section-list-renderer') ||
        child.querySelector('ytd-engagement-panel-section-list-renderer')
      )
    ));
    const lastPanelContainer = panelContainers.at(-1);
    const nextSibling = lastPanelContainer
      ? lastPanelContainer.nextSibling
      : sidebar.firstChild;

    // Avoid generating another mutation when comments are already in place.
    if (nextSibling !== commentsEl) {
      sidebar.insertBefore(commentsEl, nextSibling);
    }
  }

  const sidebarObserver = new MutationObserver(() => scheduleSidebarLayout(true));
  const geometryObserver = new ResizeObserver(() => scheduleSidebarLayout());
  let observingSidebar = false;
  const masthead = document.getElementById('masthead-container');

  function observeSidebar(enabled) {
    if (observingSidebar === enabled) return;
    observingSidebar = enabled;
    if (enabled) {
      sidebarObserver.observe(sidebar, { childList: true });
      // Observe inputs, never the comments height that this code itself writes.
      geometryObserver.observe(player);
      geometryObserver.observe(sidebar);
      if (masthead) geometryObserver.observe(masthead);
    } else {
      sidebarObserver.disconnect();
      geometryObserver.disconnect();
    }
  }

  function scheduleSidebarLayout(reposition = false) {
    if (signal.aborted || !isSidebarMode()) return;
    positionDirty ||= reposition === true;
    if (layoutFrame !== null) return;
    layoutFrame = nextFrame(() => {
      layoutFrame = null;
      if (!commentsEl.isConnected || !sidebar.isConnected || !isSidebarMode()) return;
      if (positionDirty) {
        positionDirty = false;
        syncSidebarPosition();
      }
      syncSidebarHeight();
    });
  }

  function getYouTubeHeaderBottom() {
    if (!masthead) return 0;

    return Math.max(0, masthead.getBoundingClientRect().bottom);
  }

  function getSidebarContentAboveHeight() {
    const sidebarRect = sidebar.getBoundingClientRect();
    const commentsRect = commentsEl.getBoundingClientRect();
    return Math.max(0, commentsRect.top - sidebarRect.top);
  }

  function getSidebarHeight() {
    if (!isSidebarExpanded) return player.offsetHeight;

    const expandedHeight = (
      window.innerHeight -
      getYouTubeHeaderBottom() -
      getSidebarContentAboveHeight() -
      SIDEBAR_BOTTOM_PADDING
    );

    return Math.max(SIDEBAR_MIN_EXPANDED_HEIGHT, expandedHeight);
  }

  function updateExpandCommentsButton() {
    const isVisible = isSidebarMode();
    const state = `${isVisible}:${isSidebarExpanded}`;
    if (renderedExpandState === state) return;
    renderedExpandState = state;
    expandCommentsButton.hidden = !isVisible;
    expandCommentsButton.setAttribute('aria-expanded', String(isSidebarExpanded));

    if (!isVisible) return;

    const label = isSidebarExpanded ? 'Collapse comments section' : 'Expand comments section';
    expandCommentsIcon.innerHTML = getExpandCommentsIconSvg();
    expandCommentsTooltip.textContent = '';
    const textNode = document.createElement('span');
    textNode.textContent = label;
    expandCommentsTooltip.append(textNode, createShortcutBadge(EXPAND_COMMENTS_SHORTCUT));
    expandCommentsButton.setAttribute('aria-label', label);
  }

  function getExpandCommentsIconSvg() {
    if (isSidebarExpanded) {
      return `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="sidesy-expand-comments-svg ${
          isDark ? 'stroke-light' : 'stroke-dark'
        }" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" d="M7 5l5 5 5-5M7 19l5-5 5 5" />
        </svg>`;
    }

    return `
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="sidesy-expand-comments-svg ${
        isDark ? 'stroke-light' : 'stroke-dark'
      }" aria-hidden="true">
        <path stroke-linecap="round" stroke-linejoin="round" d="M7 10l5-5 5 5M7 14l5 5 5-5" />
      </svg>`;
  }

  function syncSidebarHeight() {
    if (!isSidebarMode()) return;

    const height = `${Math.round(getSidebarHeight())}px`;
    if (commentsEl.style.height !== height) commentsEl.style.height = height;
  }

  function setSidebarHeightAnimation(isExpanding) {
    commentsEl.classList.remove('sidesy-height-expand', 'sidesy-height-collapse');
    commentsEl.classList.add(isExpanding ? 'sidesy-height-expand' : 'sidesy-height-collapse');

    if (sidebarHeightAnimationTimeout) {
      clearTimeout(sidebarHeightAnimationTimeout);
      sidebarHeightAnimationTimeout = null;
    }

    sidebarHeightAnimationTimeout = setTimeout(() => {
      commentsEl.classList.remove('sidesy-height-expand', 'sidesy-height-collapse');
      sidebarHeightAnimationTimeout = null;
    }, isExpanding ? 170 : 260);
  }

  function getActiveViewport(mode) {
    if (mode === 'sidebar') {
      const rect = commentsEl.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom };
    }
    return { top: 0, bottom: window.innerHeight };
  }

  // Returns the comment thread currently rendered at a viewport point.
  // We use this for fast anchor detection instead of scanning all threads.
  function findThreadFromPoint(x, y) {
    const elements = document.elementsFromPoint(x, y);
    for (const el of elements) {
      const thread = el.closest?.('ytd-comment-thread-renderer');
      if (thread && commentsEl.contains(thread)) return thread;
    }
    return null;
  }

  // Finds the top-most visible comment thread by sampling a few points
  // from top to bottom of the active viewport/container.
  function findTopVisibleThread(mode) {
    const { top, bottom } = getActiveViewport(mode);
    const rect = commentsEl.getBoundingClientRect();
    // Keep sample points away from viewport edges where sticky headers/overlays
    // can interfere. `8` is the screen edge gutter, `16` avoids left UI chrome.
    const sampleX = Math.max(
      8,
      Math.min(window.innerWidth - 8, rect.left + Math.max(rect.width / 2, 16))
    );
    // `12` px top/bottom inset avoids boundary flicker around container edges.
    const startY = Math.max(0, Math.min(window.innerHeight - 1, top + 12));
    const endY = Math.max(0, Math.min(window.innerHeight - 1, bottom - 12));
    // 6 samples balance accuracy and toggle-time performance on long comment lists.
    const steps = 6;

    for (let i = 0; i < steps; i += 1) {
      const ratio = steps === 1 ? 0 : i / (steps - 1);
      const y = startY + (endY - startY) * ratio;
      const thread = findThreadFromPoint(sampleX, y);
      if (thread) return thread;
    }
    return null;
  }

  function captureTopCommentAnchor() {
    const mode = isSidebarMode() ? 'sidebar' : 'default';
    const { top } = getActiveViewport(mode);
    const anchor = findTopVisibleThread(mode);
    if (!anchor) return null;

    return {
      element: anchor,
      offset: anchor.getBoundingClientRect().top - top,
    };
  }

  function getAnchorDelta(anchor, mode) {
    if (!anchor) return null;

    let anchorEl = anchor.element;
    if (!anchorEl || !anchorEl.isConnected) return null;

    const { top } = getActiveViewport(mode);
    const currentTop = anchorEl.getBoundingClientRect().top;
    const targetTop = top + anchor.offset;
    const delta = currentTop - targetTop;
    if (Math.abs(delta) < 1) return 0;
    return delta;
  }

  function restoreTopCommentAnchor(anchor, mode) {
    const delta = getAnchorDelta(anchor, mode);
    if (delta === null || delta === 0) return;

    if (mode === 'sidebar') {
      commentsEl.scrollTop += delta;
      return;
    }

    window.scrollBy({ top: delta, behavior: 'auto' });
  }

  function updateTooltip(text, shortcutInfo) {
    const state = `${text}:${shortcutInfo?.isRegistered}:${shortcutInfo?.shortcut}`;
    if (renderedTooltip === state) return;
    renderedTooltip = state;
    tooltip.textContent = '';

    const textNode = document.createElement('span');
    textNode.textContent = text;
    tooltip.append(textNode);

    if (shortcutInfo?.isRegistered && shortcutInfo.shortcut) {
      tooltip.append(createShortcutBadge(shortcutInfo.shortcut));
    }
  }

  function getTooltipText() {
    return isSidebarMode() ? 'Show comments below video' : 'Show comments in sidebar';
  }

  function syncAndRenderTooltip() {
    getToggleShortcutInfo().then((info) => {
      if (signal.aborted) return;
      shortcutInfo = info;
      updateTooltip(getTooltipText(), info);
    });
  }

  function defaultView() {
    observeSidebar(false);
    commentsEl.classList.remove('popout', 'dark-mode', 'light-mode');
    commentsEl.style.removeProperty('height');
    updateExpandCommentsButton();
    iconContainer.innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="comments-icon ${
        isDark ? 'stroke-light' : 'stroke-dark'
      }">
        <path stroke-linecap="round" stroke-linejoin="round" d="M12.75 15l3-3m0 0l-3-3m3 3h-7.5M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>`;

    if (originalPosition.isConnected) {
      if (originalPosition.nextSibling !== commentsEl) originalPosition.after(commentsEl);
    } else if (commentsEl.parentElement !== originalCommentsContainer) {
      originalCommentsContainer.append(commentsEl);
    }
    updateTooltip(getTooltipText(), shortcutInfo);
  }

  function sidebarView() {
    if (isTheaterMode()) {
      videoSizeButton.click();
    }
    commentsEl.classList.add('popout', isDark ? 'dark-mode' : 'light-mode');
    iconContainer.innerHTML = `
    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="comments-icon ${
      isDark ? 'stroke-light' : 'stroke-dark'
    }">
      <path stroke-linecap="round" stroke-linejoin="round" d="M11.25 9l-3 3m0 0l3 3m-3-3h7.5M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>`;

    updateExpandCommentsButton();
    updateTooltip(getTooltipText(), shortcutInfo);
    observeSidebar(true);
    scheduleSidebarLayout(true);
  }

  function switchMode(targetMode, preserveAnchor = true) {
    if (signal.aborted) return;
    pendingScrollRestore?.();
    savePosition(targetMode);
    if (targetMode === 'default' && !autoScrollOnToggle) {
      const { scrollX, scrollY } = window;
      const overflowAnchor = page.style.getPropertyValue('overflow-anchor');
      const overflowAnchorPriority = page.style.getPropertyPriority('overflow-anchor');
      // Moving the focused comments can also trigger browser scroll anchoring.
      page.style.setProperty('overflow-anchor', 'none');
      defaultView();
      window.scrollTo({ left: scrollX, top: scrollY, behavior: 'instant' });
      pendingScrollRestore = () => {
        if (overflowAnchor) {
          page.style.setProperty('overflow-anchor', overflowAnchor, overflowAnchorPriority);
        } else {
          page.style.removeProperty('overflow-anchor');
        }
        pendingScrollRestore = null;
      };
      nextFrame(() => {
        window.scrollTo({ left: scrollX, top: scrollY, behavior: 'instant' });
        pendingScrollRestore?.();
      });
      return;
    }

    const anchor = preserveAnchor ? captureTopCommentAnchor() : null;

    if (targetMode === 'sidebar') sidebarView();
    else defaultView();

    if (targetMode === 'sidebar') {
      page.scrollIntoView({ behavior: 'smooth' });
      if (!anchor) return;
      nextFrame(() => {
        restoreTopCommentAnchor(anchor, 'sidebar');
      });
      return;
    }

    if (!anchor) return;

    nextFrame(() => {
      restoreTopCommentAnchor(anchor, targetMode);
    });
  }

  function handleToggleClick() {
    switchMode(isSidebarMode() ? 'default' : 'sidebar');
  }

  function handleExpandCommentsClick() {
    const willExpand = !isSidebarExpanded;
    setSidebarHeightAnimation(willExpand);
    isSidebarExpanded = willExpand;
    updateExpandCommentsButton();
    scheduleSidebarLayout();
    saveSidebarExpanded(isSidebarExpanded);
  }

  function handleExpandCommentsKeydown(event) {
    if (event.defaultPrevented || event.repeat) return;
    if (event.key.toLowerCase() !== 'z') return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (!isSidebarMode() || isEditableTarget(event.target)) return;

    event.preventDefault();
    handleExpandCommentsClick();
  }

  const header = document.createElement('header');
  header.classList.add('comments-header');
  header.append(expandCommentsButton, popButton);
  commentsEl.prepend(header);

  let pendingScrollRestore = null;
  function handleTheaterChange() {
    if (isTheaterMode() && isSidebarMode()) {
      switchMode('default');
    }
  }
  // The watch-page attribute is authoritative, including keyboard shortcuts and
  // localized YouTube controls. Click parity drifts and leaked across videos.
  const theaterObserver = new MutationObserver(handleTheaterChange);
  if (watch !== document) {
    theaterObserver.observe(watch, { attributes: true, attributeFilter: ['theater'] });
  }
  popButton.addEventListener('click', handleToggleClick, { signal });
  popButton.addEventListener('mouseenter', syncAndRenderTooltip, { signal });
  expandCommentsButton.addEventListener('click', handleExpandCommentsClick, { signal });
  document.addEventListener('keydown', handleExpandCommentsKeydown, { signal });
  window.addEventListener('resize', scheduleSidebarLayout, { signal, passive: true });
  function handleStorageChange(changes, areaName) {
    if (areaName === 'local' && changes.auto_scroll_on_toggle) {
      autoScrollOnToggle = changes.auto_scroll_on_toggle.newValue !== false;
    }
  }
  chrome.storage.onChanged.addListener(handleStorageChange);
  function restoreView() {
    if (commentsEl.isConnected && originalPosition.isConnected && originalPosition.nextSibling !== commentsEl) {
      originalPosition.after(commentsEl);
    } else if (commentsEl.isConnected && !originalPosition.isConnected) {
      const container = watch.querySelector('#below');
      if (container && commentsEl.parentElement !== container) container.append(commentsEl);
    }
    originalPosition.remove();
    for (const [property, { value, priority }] of originalStyle) {
      if (value) commentsEl.style.setProperty(property, value, priority);
      else commentsEl.style.removeProperty(property);
    }
    for (const [name, present] of originalClasses) commentsEl.classList.toggle(name, present);
  }

  activeExtensionCleanup = (retainView) => {
    lifetime.abort();
    for (const frame of frames) cancelAnimationFrame(frame);
    frames.clear();
    layoutFrame = null;
    pendingScrollRestore?.();
    chrome.storage.onChanged.removeListener(handleStorageChange);
    sidebarObserver.disconnect();
    geometryObserver.disconnect();
    theaterObserver.disconnect();
    if (sidebarHeightAnimationTimeout) {
      clearTimeout(sidebarHeightAnimationTimeout);
      sidebarHeightAnimationTimeout = null;
      commentsEl.classList.remove('sidesy-height-expand', 'sidesy-height-collapse');
    }
    header.remove();
    if (retainView) {
      retainedView = { commentsEl, originalStyle, originalClasses, originalPosition, restore: restoreView };
    } else {
      restoreView();
    }
  };

  chrome.storage.local.get(['comments_placement', 'sidebar_comments_expanded', 'auto_scroll_on_toggle']).then((data) => {
    if (signal.aborted) return;
    isSidebarExpanded = data.sidebar_comments_expanded === true;
    autoScrollOnToggle = data.auto_scroll_on_toggle !== false;

    if (data.comments_placement === 'default') defaultView();
    else sidebarView();
  }).catch(() => {
    if (!signal.aborted) defaultView();
  });

  maybeShowAnnouncement(isDark, signal);
  maybeShowDeveloperMessage(isDark, signal);
}
