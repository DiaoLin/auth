let queue = Promise.resolve();
let styled = false;

export function showPhiDialog({ title, message, choices, defaultChoice, input, cancel = '取消' }) {
  const show = () => new Promise(resolve => {
    if (!styled) {
      const style = document.createElement('style');
      style.textContent = `
        .phi-dialog { box-sizing:border-box; width:min(30rem,calc(100% - 2rem)); max-height:calc(100% - 2rem);
          margin:auto; padding:1.3rem; border:1px solid #475569; border-radius:14px; color:#e2e8f0; background:#111827;
          box-shadow:0 16px 50px #0008; font:normal 15px/1.5 system-ui,sans-serif; text-align:left; }
        .phi-dialog::backdrop { background:#020617b8; }
        .phi-dialog h2 { margin:0 0 .6rem; font:600 1.25rem system-ui,sans-serif; color:#fff; }
        .phi-dialog p { margin:0 0 1rem; white-space:pre-wrap; overflow-wrap:anywhere; }
        .phi-dialog input { box-sizing:border-box; display:block; width:100%; margin:0 0 1rem; padding:.5rem;
          border:1px solid #64748b; border-radius:6px; background:#020617; color:inherit; font:inherit; }
        .phi-dialog-actions { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:.5rem; }
        .phi-dialog button { min-height:40px; max-width:100%; padding:.35rem .75rem; border:1px solid #64748b;
          border-radius:7px; background:#1e293b; color:inherit; font:inherit; overflow-wrap:anywhere; cursor:pointer; }
        .phi-dialog button[data-primary] { background:#0e7490; border-color:#22d3ee; color:#fff; }
        .phi-dialog button:focus-visible, .phi-dialog input:focus-visible { outline:2px solid #67e8f9; outline-offset:2px; }
      `;
      document.head.append(style);
      styled = true;
    }

    const dialog = document.createElement('dialog');
    dialog.className = 'phi-dialog';
    dialog.setAttribute('aria-labelledby', 'phi-dialog-title');
    dialog.setAttribute('aria-describedby', 'phi-dialog-message');
    const form = document.createElement('form');
    const heading = document.createElement('h2');
    heading.id = 'phi-dialog-title';
    heading.textContent = title;
    const body = document.createElement('p');
    body.id = 'phi-dialog-message';
    body.textContent = message;
    form.append(heading, body);

    const actions = document.createElement('div');
    actions.className = 'phi-dialog-actions';
    const field = input == null ? null : document.createElement('input');
    if (field) {
      field.value = input;
      field.setAttribute('aria-label', message);
      form.append(field);
    }
    let result = null;
    let focus = field;
    for (const [value, label] of choices) {
      const button = document.createElement('button');
      button.type = 'submit';
      button.value = value;
      button.textContent = label;
      if (value === defaultChoice) {
        button.dataset.primary = '';
        focus ??= button;
      }
      actions.append(button);
    }
    if (cancel) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = cancel;
      button.addEventListener('click', () => dialog.close());
      actions.append(button);
      focus ??= button;
    }
    form.append(actions);
    form.addEventListener('submit', event => {
      event.preventDefault();
      result = field ? field.value : event.submitter?.value ?? defaultChoice;
      dialog.close();
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(result);
    }, { once: true });
    dialog.append(form);
    document.body.append(dialog);
    dialog.showModal();
    focus?.focus();
  });
  const result = queue.then(show);
  queue = result.catch(() => {});
  return result;
}

export function phiNotice(title, message) {
  return showPhiDialog({ title, message, choices: [['ok', '确定']], defaultChoice: 'ok', cancel: '' });
}

export function phiInput(title, message, value = '') {
  return showPhiDialog({ title, message, choices: [['ok', '确定']], defaultChoice: 'ok', input: value });
}
