import './problem-authoring.css';

import { addPage, NamedPage, request } from '@hydrooj/ui-default';

addPage(new NamedPage('problem_main', () => {
  const routes = UiContext.guidedProblemCreate;
  if (!routes || typeof HTMLDialogElement === 'undefined' || !HTMLDialogElement.prototype.showModal) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'guided-create-dialog';
  dialog.setAttribute('aria-labelledby', 'guided-create-title');
  dialog.innerHTML = `
        <h2 id="guided-create-title">创建题目</h2>
        <a data-kind="objective" data-no-instant>客观题添加<span>创建单选、多选、判断和填空题组</span></a>
        <a data-kind="programming" data-no-instant>简易编程题添加<span>编写 Markdown 题面，逐个录入后台测试点</span></a>
        <a data-kind="original" data-no-instant>原版编程题添加<span>打开 Hydro 原有创建表单</span></a>
        <form method="dialog"><button class="rounded button">取消</button></form>`;
  for (const link of dialog.querySelectorAll('a')) link.href = routes[link.dataset.kind];
  let opener;
  dialog.addEventListener('close', () => opener?.focus());
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  document.body.append(dialog);

  // Capture before Hydro's normal link handling, including after a list search.
  document.addEventListener('click', (event) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest('a.menu__link');
    if (!link || link.getAttribute('href') !== routes.original || dialog.open) return;
    event.preventDefault();
    event.stopPropagation();
    opener = link;
    dialog.showModal();
  }, true);
}));

const kindLabels = { single: '单选题', multiple: '多选题', boolean: '判断题', fill: '填空题' };
const letter = (index) => String.fromCharCode(65 + index);
const field = (root, name) => root.querySelector(`[name="${name}"]`);
const action = (root, name) => root.querySelector(`[data-action="${name}"]`);
const clone = (id) => document.getElementById(id).content.firstElementChild.cloneNode(true);
const PREVIEW_CONTROL = /^\{\{ (input|select|multiselect)\(\d+\) \}\}$/;

function populatePreview(preview, html, objective) {
  preview.innerHTML = html;
  const paragraphs = objective ? preview.querySelectorAll(':scope > p') : [];
  for (const paragraph of paragraphs) {
    const match = PREVIEW_CONTROL.exec(paragraph.textContent.trim());
    if (!match) continue;
    if (match[1] === 'input') {
      const input = document.createElement('input');
      input.className = 'textbox';
      input.setAttribute('aria-label', '填空作答预览');
      input.placeholder = '请输入答案';
      input.disabled = true;
      paragraph.replaceChildren(input);
    } else if (paragraph.nextElementSibling?.tagName === 'UL') {
      const list = paragraph.nextElementSibling;
      const options = Array.from(list.children, (option, index) => {
        const label = document.createElement('label');
        label.className = 'guided-check';
        const input = document.createElement('input');
        input.type = match[1] === 'select' ? 'radio' : 'checkbox';
        input.disabled = true;
        const content = document.createElement('div');
        content.append(`${letter(index)}. `, ...option.childNodes);
        label.append(input, content);
        const row = document.createElement('div');
        row.append(label);
        return row;
      });
      paragraph.remove();
      list.replaceWith(...options);
    }
  }
}

addPage(new NamedPage('guided_problem_create', () => {
  const form = document.getElementById('guided-problem-form');
  if (!form) return;
  const objective = form.dataset.kind === 'objective';
  const maxItems = Number(form.dataset.maxItems);
  const maxOptions = Number(form.dataset.maxOptions);
  const maxBytes = Number(form.dataset.maxBytes);
  const entries = form.querySelector('.guided-items');
  const summary = form.querySelector('.guided-summary');
  const error = form.querySelector('.guided-error');
  const preview = form.querySelector('.guided-preview');
  const previewStatus = form.querySelector('.guided-preview-status');
  const controls = form.querySelector('fieldset');
  const submitButton = form.querySelector('[type="submit"]');
  let sequence = 0;
  let busy = false;
  let previewTimer;
  let previewRevision = 0;
  let lastPreview;

  function addOption(card) {
    const option = clone('guided-option-template');
    const answer = option.querySelector('[data-answer]');
    answer.type = card.dataset.kind === 'single' ? 'radio' : 'checkbox';
    answer.name = `answer-${card.dataset.id}`;
    card.querySelector('.guided-options').append(option);
    return option;
  }

  function addItem() {
    const card = clone('guided-item-template');
    if (objective) {
      const kind = field(form, 'questionKind').value;
      card.dataset.id = String(++sequence);
      card.dataset.kind = kind;
      if (kind === 'single' || kind === 'multiple') {
        card.querySelector('.guided-choices').hidden = false;
        for (let i = 0; i < 4; i++) addOption(card);
      } else if (kind === 'boolean') {
        card.querySelector('.guided-boolean').hidden = false;
        field(card, 'booleanAnswer').disabled = false;
      } else {
        card.querySelector('.guided-fill').hidden = false;
        field(card, 'fillAnswer').disabled = false;
      }
    }
    entries.append(card);
    return card;
  }

  function update() {
    let total = 0;
    Array.from(entries.children).forEach((card, index, cards) => {
      const name = objective ? `小题 ${index + 1} · ${kindLabels[card.dataset.kind]}` : `测试点 ${index + 1}`;
      card.querySelector('.guided-item-title').textContent = name;
      action(card, 'up').disabled = index === 0;
      action(card, 'down').disabled = index === cards.length - 1;
      total += field(card, 'score').valueAsNumber || 0;
      if (objective) {
        const options = Array.from(card.querySelectorAll('.guided-option'));
        action(card, 'add-option').disabled = options.length >= maxOptions;
        options.forEach((option, i) => {
          for (const label of option.querySelectorAll('.guided-option-label')) {
            label.textContent = `选项 ${letter(i)}`;
          }
          action(option, 'remove-option').disabled = options.length <= 2;
        });
      }
    });
    action(form, 'add').disabled = entries.children.length >= maxItems;
    summary.textContent = `${objective ? '小题' : '测试点'} ${entries.children.length} 项 · 总分 ${total} 分`;
  }

  function showError(message) {
    error.textContent = message;
    error.hidden = !message;
    if (message) error.scrollIntoView({ block: 'nearest' });
  }

  function serialize(isPreview = false) {
    const draft = { title: field(form, 'title').value };
    if (!isPreview) draft.hidden = field(form, 'hidden').checked;
    const cards = Array.from(entries.children);
    if (!isPreview && !cards.length) throw new Error(objective ? '请至少添加一道小题' : '请至少添加一个测试点');
    if (objective) {
      draft.questions = cards.map((card, index) => {
        const kind = card.dataset.kind;
        const question = { kind, content: field(card, 'stem').value, score: field(card, 'score').valueAsNumber };
        if (kind === 'single' || kind === 'multiple') {
          const options = Array.from(card.querySelectorAll('.guided-option'));
          question.options = options.map((option) => option.querySelector('textarea').value);
          if (!isPreview) {
            question.answers = options.flatMap((option, i) => option.querySelector('[data-answer]').checked ? [i + 1] : []);
            if (!question.answers.length) throw new Error(`第 ${index + 1} 小题请选择标准答案`);
          }
        } else if (!isPreview) {
          question.answer = field(card, kind === 'boolean' ? 'booleanAnswer' : 'fillAnswer').value;
        }
        return question;
      });
    } else {
      draft.content = field(form, 'content').value;
      if (isPreview) return draft;
      draft.timeMs = field(form, 'timeMs').valueAsNumber;
      draft.memoryMb = field(form, 'memoryMb').valueAsNumber;
      draft.tests = cards.map((card) => ({
        input: field(card, 'input').value,
        output: field(card, 'output').value,
        emptyInput: field(card, 'emptyInput').checked,
        emptyOutput: field(card, 'emptyOutput').checked,
        score: field(card, 'score').valueAsNumber,
      }));
    }
    return draft;
  }

  function schedulePreview(delay = 300) {
    const draft = serialize(true);
    const content = JSON.stringify(draft);
    if (delay && content === lastPreview) return;
    lastPreview = content;
    const revision = ++previewRevision;
    clearTimeout(previewTimer);
    previewStatus.textContent = '正在更新题面…';
    previewTimer = setTimeout(async () => {
      try {
        if (new TextEncoder().encode(content).length > maxBytes) throw new Error('题面超过 6 MiB');
        const { html } = await request.post(window.location.pathname, { draft, preview: true });
        if (revision !== previewRevision) return;
        populatePreview(preview, html, objective);
        previewStatus.textContent = '';
      } catch (cause) {
        if (revision !== previewRevision) return;
        previewStatus.textContent = cause.message || '预览失败，请点击刷新预览';
      }
    }, delay);
  }

  async function save() {
    if (busy || !form.reportValidity()) return;
    showError('');
    try {
      const draft = serialize();
      if (new TextEncoder().encode(JSON.stringify(draft)).length > maxBytes) {
        throw new Error('题目和测试数据合计不能超过 6 MiB');
      }
      busy = true;
      controls.disabled = submitButton.disabled = true;
      submitButton.textContent = '保存中…';
      const result = await request.post(window.location.pathname, { draft, token: form.dataset.token });
      window.location.assign(result.url);
      return;
    } catch (cause) {
      showError(cause.message || '请求失败，请重试');
    }
    busy = false;
    controls.disabled = submitButton.disabled = false;
    submitButton.textContent = '创建并保存';
  }

  form.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button || busy) return;
    const card = button.closest('.guided-item');
    switch (button.dataset.action) {
      case 'refresh-preview':
        schedulePreview(0);
        return;
      case 'add':
        addItem().querySelector('textarea').focus();
        break;
      case 'add-option':
        addOption(card).querySelector('textarea').focus();
        break;
      case 'remove-option':
        button.closest('.guided-option').remove();
        break;
      case 'remove':
        card.remove();
        action(form, 'add').focus();
        break;
      case 'up':
        entries.insertBefore(card, card.previousElementSibling);
        break;
      case 'down':
        entries.insertBefore(card.nextElementSibling, card);
        break;
      default:
        return;
    }
    update();
    schedulePreview();
  });
  form.addEventListener('input', () => {
    update();
    schedulePreview();
  });
  form.addEventListener('change', (event) => {
    const checkbox = event.target;
    if (!['emptyInput', 'emptyOutput'].includes(checkbox.name)) return;
    const input = field(checkbox.closest('.guided-item'), checkbox.name === 'emptyInput' ? 'input' : 'output');
    // eslint-disable-next-line no-alert
    if (checkbox.checked && input.value !== '' && !window.confirm('确认使用空内容会清除此字段，是否继续？')) {
      checkbox.checked = false;
    }
    if (checkbox.checked) input.value = '';
    input.disabled = checkbox.checked;
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void save();
  });

  addItem();
  update();
  form.hidden = false;
  document.getElementById('guided-problem-loading').hidden = true;
  schedulePreview(0);
}));
