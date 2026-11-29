// The rating addon's registration dialog also serves imported league accounts.
for (const formal of document.querySelectorAll('[data-rating-registration-form] input[name="ratingParticipation"][value="true"]')) {
    formal.disabled = true;
    formal.closest('label')?.classList.add('is-disabled');
    const star = formal.form?.querySelector('input[name="ratingParticipation"][value="false"]');
    if (star) star.checked = true;
}
