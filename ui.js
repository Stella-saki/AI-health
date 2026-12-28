(() => {
  'use strict';
  const get = id => document.getElementById(id);

  function equipDialogs() {
    const selector = '.modal, .sheet-mask, .drawer-mask, .cf-mask, .ui-volunteer .mask';
    const active = [];
    const tracking = new Map();
    let lastOutside = null;
    document.addEventListener('focusin', event => {
      if (!event.target.closest(selector)) lastOutside = event.target;
    });
    function update(panel) {
      const opened = panel.classList.contains('show');
      if (opened === tracking.has(panel)) return;
      if (opened) {
        tracking.set(panel, panel.contains(document.activeElement) ? lastOutside : document.activeElement);
        active.push(panel);
        panel.setAttribute('role', 'dialog');
        panel.setAttribute('aria-modal', 'true');
        const title = panel.querySelector('h2,h3,.modal-title,.sheet-title,.dw-title');
        if (title) {
          if (!title.id) title.id = panel.id + '-title';
          panel.setAttribute('aria-labelledby', title.id);
        }
        const focus = panel.querySelector('input:not([type=hidden]),select,textarea,[data-ui-close],button');
        focus?.focus({preventScroll: true});
      } else {
        const origin = tracking.get(panel);
        tracking.delete(panel);
        active.splice(active.indexOf(panel), 1);
        if (origin?.isConnected) origin.focus({preventScroll: true});
      }
    }
    const observer = new MutationObserver(records => records.forEach(({target}) => update(target)));
    for (const panel of document.querySelectorAll(selector)) {
      const close = panel.querySelector('[data-ui-close],button[id$=Cancel],button[id$=Close],button[id$=CloseBtn],button[id$=CancelBtn]');
      if (!close) continue;
      close.dataset.uiClose = '';
      observer.observe(panel, {attributes: true, attributeFilter: ['class']});
      update(panel);
    }
    document.addEventListener('keydown', event => {
      if (document.querySelector('dialog[open]')) return;
      const panel = active.at(-1);
      if (!panel) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        panel.querySelector('[data-ui-close]')?.click();
      }
      if (event.key !== 'Tab') return;
      const controls = [...panel.querySelectorAll('button,input,select,textarea,a[href],[tabindex]')]
        .filter(x => !x.disabled && x.tabIndex >= 0 && x.getClientRects().length);
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    });
  }

  function equipAdmin() {
    const sidebar = get('sidebar');
    const links = [...sidebar.querySelectorAll('[data-page]')];
    const crumb = get('uiCurrentPage');
    function sync() {
      for (const link of links) {
        if (link.classList.contains('on')) {
          link.setAttribute('aria-current', 'page');
          crumb.textContent = link.querySelector('.mi-label').textContent;
        } else link.removeAttribute('aria-current');
      }
      get('sideToggle').setAttribute('aria-expanded', String(!document.body.classList.contains('side-mini')));
    }
    links.forEach(link => link.addEventListener('click', () => queueMicrotask(() => {
      sync();
      window.scrollTo(0, 0);
      const title = get('page-' + link.dataset.page).querySelector('h2');
      title.tabIndex = -1;
      title.focus({preventScroll: true});
    })));
    get('uiHome').onclick = event => {
      event.preventDefault();
      links.find(link => link.dataset.page === 'overview').click();
    };
    get('sideToggle').addEventListener('click', sync);
    document.querySelectorAll('.tbl-card').forEach(card => {
      card.tabIndex = 0;
      card.setAttribute('role','region');
      card.setAttribute('aria-label', (card.closest('.page')?.querySelector('h2')?.textContent || '业务') + '数据表格，可横向滚动');
    });
    sync();
  }

  function equipFamily() {
    get('uiFamilyAlerts').onclick = () => document.querySelector('[data-tab=alerts]').click();
    get('uiFamilyRecords').onclick = () => {
      get('bizFamily').querySelector('[data-care-records]')?.setAttribute('open', '');
      get('bizFamily').scrollIntoView({block: 'start'});
      get('refreshRecords')?.focus({preventScroll: true});
    };
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && get('elderSwitchBtn').getAttribute('aria-expanded') === 'true') {
        get('elderSwitchBtn').click();
        get('elderSwitchBtn').focus();
      }
    });
  }

  function equipElder() {
    document.querySelectorAll('[data-prompt]').forEach(button => {
      button.onclick = () => {
        const input = get('typeInput');
        if (!input.getClientRects().length) get('inputSwitch').click();
        input.value = button.dataset.prompt;
        input.focus();
      };
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    equipDialogs();
    if (document.body.classList.contains('ui-admin')) equipAdmin();
    if (document.body.classList.contains('ui-family')) equipFamily();
    if (document.body.classList.contains('ui-elder')) equipElder();
  });
})();
