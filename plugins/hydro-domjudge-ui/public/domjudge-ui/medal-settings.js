for (const settings of document.querySelectorAll('[data-medal-settings]')) {
  function syncMode() {
    const mode = settings.querySelector('[name="dj_medal_mode"]:checked').value;
    for (const group of settings.querySelectorAll('[data-medal-unit]')) {
      group.disabled = group.dataset.medalUnit !== mode;
      group.hidden = group.disabled;
    }
  }
  settings.addEventListener('change', (event) => {
    if (event.target.name === 'dj_medal_mode') syncMode();
  });
  // Clone posts to the create route, which has no source contest. Carry the
  // saved values of the inactive mode without validating an unfinished edit.
  settings.closest('form').addEventListener('formdata', (event) => {
    for (const input of settings.querySelectorAll('fieldset:disabled input')) {
      event.formData.set(input.name, input.defaultValue);
    }
  });
  window.addEventListener('pageshow', syncMode);
  syncMode();
}
