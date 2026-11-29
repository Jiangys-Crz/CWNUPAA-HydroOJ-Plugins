for (const form of document.querySelectorAll('[data-booklet-upload]')) {
  const input = form.elements.file;
  const zone = input.closest('label');
  const title = zone.querySelector('[data-file-title]');
  const detail = zone.querySelector('[data-file-detail]');
  const picker = zone.querySelector('.dj-pick');
  const error = form.querySelector('[data-file-error]');
  const submit = form.querySelector('button[type="submit"]');
  const defaultTitle = matchMedia('(pointer: fine)').matches ? '将题面 PDF 拖到这里' : title.textContent;
  const defaultDetail = detail.textContent;
  const submitLabel = submit.textContent;
  const limit = Number(input.dataset.limit);

  function showSelection(message = '') {
    const file = input.files[0];
    if (file && !file.size) message = '文件为空，请重新选择题面 PDF。';
    if (file && file.size > limit) message = '文件超过本站比赛文件大小限制，请重新选择。';
    title.textContent = file ? file.name : defaultTitle;
    detail.textContent = defaultDetail;
    if (file) {
      const mib = 1024 * 1024;
      if (file.size >= mib) detail.textContent = (file.size / mib).toFixed(1) + ' MiB';
      else if (file.size >= 1024) detail.textContent = Math.ceil(file.size / 1024) + ' KiB';
      else detail.textContent = file.size + ' B';
    }
    zone.classList.toggle('has-file', !!file);
    picker.textContent = file ? '重新选择' : '选择文件';
    error.textContent = message;
    error.hidden = !message;
    input.setCustomValidity(message);
    input.setAttribute('aria-invalid', String(!!message));
    submit.disabled = !file || !!message;
    submit.textContent = submitLabel;
  }

  zone.classList.add('is-enhanced');
  picker.hidden = false;
  showSelection();
  input.addEventListener('change', () => showSelection());
  zone.addEventListener('dragover', (event) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    zone.classList.add('is-dragging');
  });
  zone.addEventListener('dragleave', (event) => {
    if (!zone.contains(event.relatedTarget)) zone.classList.remove('is-dragging');
  });
  zone.addEventListener('drop', (event) => {
    zone.classList.remove('is-dragging');
    const files = event.dataTransfer.files;
    if (!files.length) return;
    event.preventDefault();
    if (files.length !== 1) {
      input.value = '';
      showSelection('一次只能上传一份题面 PDF，请重新选择。');
      return;
    }
    input.files = files;
    showSelection();
  });
  form.addEventListener('submit', () => {
    submit.disabled = true;
    submit.textContent = '正在上传并处理…';
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) showSelection();
  });
}
