const PHONE_NUMBER = /^\+[1-9]\d{6,14}$/;
const HOTLINE_CODE = /^\d{6}$/;
const DONATION_URL = 'https://irgunshiuraitorah.com/donate.html?method=stripe';
const MAX_BATCH = 100;
const CACHE_MS = 60_000;

function catalogId(item, kind) {
  const sourceId = String(item?.id || (kind === 'audio' ? item?.rawAudioId : item?.vimeoId) || '').trim();
  if (/^series-[a-f0-9]{24}$/.test(sourceId)) return `series:${sourceId}`;
  if (kind === 'audio') {
    const id = sourceId.replace(/^audio:/, '');
    return /^[A-Za-z0-9_-]{1,128}$/.test(id) ? `audio:${id}` : '';
  }
  const vimeoId = String(item?.vimeoId || sourceId).match(/^(\d+)(?::[a-z0-9]+)?$/i)?.[1];
  return vimeoId ? `vimeo:${vimeoId}` : '';
}

export function hotlineSlot(item, kind, title, escape) {
  const id = catalogId(item, kind);
  return id ? `<div class="shiur-hotline" data-hotline-id="${id}" data-hotline-title="${escape(title)}" hidden></div>` : '';
}

function labels(language) {
  return language === 'he' ? {
    hotline:'קו השיעורים', code:'קוד', listen:'האזנה בטלפון', share:'שיתוף קוד השיעור',
    donate:'תרומה בכרטיס', dial:'לאחר המענה, הקישו 0 ופעלו לפי ההנחיות להזנת קוד השיעור.',
    copied:'קוד השיעור הועתק.', copyFailed:'לא ניתן להעתיק את קוד השיעור.'
  } : {
    hotline:'Hotline', code:'Code', listen:'Listen by Phone', share:'Share Hotline Code',
    donate:'Donate by Card', dial:'After the hotline answers, press 0 and follow the prompts to enter the code.',
    copied:'Hotline code copied.', copyFailed:'Could not copy the hotline code.'
  };
}

async function copyText(document, text) {
  try {
    if (document.defaultView?.navigator.clipboard?.writeText) {
      await document.defaultView.navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Some in-app WebViews require a document selection to write to the clipboard.
  }
  const active = document.activeElement;
  const input = document.createElement('textarea');
  input.value = text;
  input.readOnly = true;
  input.className = 'shiur-hotline-clipboard';
  document.body.append(input);
  try {
    input.select();
    input.setSelectionRange(0, text.length);
    return document.execCommand?.('copy') === true;
  } catch {
    return false;
  } finally {
    input.remove();
    active?.focus({preventScroll:true});
  }
}

export function createHotlineUi({website, language, notify, openDonation, fetcher = fetch}) {
  const cache = new Map();
  const pending = new Map();

  async function fetchBatch(ids) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8_000);
    try {
      const url = new URL('api/hotline/codes', website);
      url.searchParams.set('ids', ids.join(','));
      const response = await fetcher(url, {credentials:'omit', signal:controller.signal});
      if (!response.ok) throw new Error('Hotline availability is temporarily unavailable');
      const data = await response.json();
      const phoneNumber = typeof data?.phoneNumber === 'string' && PHONE_NUMBER.test(data.phoneNumber) ? data.phoneNumber : '';
      const donationUrl = data?.donationUrl === DONATION_URL ? DONATION_URL : '';
      for (const id of ids) {
        const code = data?.codes?.[id];
        const entry = phoneNumber && typeof code === 'string' && HOTLINE_CODE.test(code) ? {phoneNumber, code, donationUrl} : null;
        cache.set(id, {entry, expires:Date.now() + CACHE_MS});
      }
    } catch {
      for (const id of ids) cache.set(id, {entry:null, expires:Date.now() + 10_000});
    } finally {
      clearTimeout(timeout);
    }
  }

  function paint(slot) {
    const item = cache.get(slot.dataset.hotlineId);
    const entry = item?.expires > Date.now() ? item.entry : null;
    const words = labels(language());
    const key = entry ? `${entry.phoneNumber}/${entry.code}/${entry.donationUrl}/${words.listen}` : '';
    if ((slot.dataset.hotlineDisplay || '') === key) return;
    slot.dataset.hotlineDisplay = key;
    slot.hidden = !entry;
    slot.replaceChildren();
    if (!entry) return;

    const document = slot.ownerDocument;
    const details = document.createElement('div');
    details.className = 'shiur-hotline-details';
    const number = document.createElement('bdi');
    number.textContent = entry.phoneNumber;
    const code = document.createElement('bdi');
    code.textContent = entry.code;
    details.append(`${words.hotline} `, number, ` · ${words.code} `, code);

    const actions = document.createElement('div');
    actions.className = 'shiur-hotline-actions';
    const listen = document.createElement('a');
    listen.href = `tel:${entry.phoneNumber}`;
    listen.textContent = words.listen;
    const hint = document.createElement('small');
    hint.className = 'shiur-hotline-hint';
    hint.textContent = words.dial;
    const share = document.createElement('button');
    share.type = 'button';
    share.textContent = words.share;
    share.addEventListener('click', async () => {
      const text = `${slot.dataset.hotlineTitle}\n${words.hotline}: ${entry.phoneNumber}\n${words.code}: ${entry.code}`;
      notify(await copyText(document, text) ? words.copied : words.copyFailed);
    });
    actions.append(listen, share);
    if (entry.donationUrl) {
      const donate = document.createElement('a');
      donate.href = entry.donationUrl;
      donate.textContent = words.donate;
      donate.addEventListener('click', event => {
        event.preventDefault();
        void openDonation(entry.donationUrl);
      });
      actions.append(donate);
    }
    slot.append(details, actions, hint);
  }

  function update(root) {
    const slots = Array.from(root.querySelectorAll('[data-hotline-id]'));
    const ids = new Set(slots.map(slot => slot.dataset.hotlineId));
    const needed = Array.from(ids).filter(id => !pending.has(id) && !(cache.get(id)?.expires > Date.now()));
    for (let start = 0; start < needed.length; start += MAX_BATCH) {
      const batch = needed.slice(start, start + MAX_BATCH);
      const request = fetchBatch(batch).finally(() => batch.forEach(id => pending.delete(id)));
      for (const id of batch) pending.set(id, request);
    }
    const pendingBatches = new Set(Array.from(ids, id => pending.get(id)).filter(Boolean));
    slots.forEach(paint);
    if (pendingBatches.size) {
      // Update only the Hotline controls, preserving the underlying media/player elements.
      void Promise.all(pendingBatches).then(() => slots.filter(slot => slot.isConnected).forEach(paint));
    }
  }

  return {update};
}
