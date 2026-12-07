// Keyboard and screen-reader behaviour shared by the sheets that have no code of their own for it:
// the bottom sheets (salary day, savings goal, account, balances, transfer, pot, template item) and the
// limit and trip sheets. Escape closes the open one, Tab stays inside it, and they are announced as dialogs.
// The Add sheet (add.js) and the export sheet (report.js) already do all of this themselves.
const backdrop = document.getElementById('sheet-backdrop');

document.querySelectorAll('.bottom-sheet:not(.add-sheet)').forEach((s) => {
  s.setAttribute('role', 'dialog');
  s.setAttribute('aria-modal', 'true');
  const t = s.querySelector('.sheet-title');
  if (t) {
    if (!t.id) t.id = s.id + '-title';
    s.setAttribute('aria-labelledby', t.id);
  } else {
    s.setAttribute('aria-label', 'Account');   // the Google account sheet has no title line
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' && e.key !== 'Tab') return;
  const open = document.querySelector('.bottom-sheet.active:not(.add-sheet), .lim-sheet');
  if (!open) return;

  if (e.key === 'Escape') {
    // Same as tapping outside the sheet, so each screen's own clean-up runs
    if (open.classList.contains('bottom-sheet')) backdrop.click();
    else open.parentElement.click();
    return;
  }

  const f = [...open.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])')]
    .filter((el) => el.offsetParent !== null);
  if (!f.length) return;
  const first = f[0], last = f[f.length - 1];
  if (!open.contains(document.activeElement)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
  else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});
