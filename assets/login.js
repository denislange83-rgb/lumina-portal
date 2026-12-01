/* Lumina Energy client portal: sign-in with a one-time code sent by e-mail. */
'use strict';
(function () {
  if (window.top !== window.self) { document.body.textContent = ''; return; }   // never inside another site's frame
  const P = window.Portal;
  const C = window.PORTAL_CONFIG || {};
  const $ = id => document.getElementById(id);
  const msg = (text, kind) => { $('msg').textContent = text || ''; $('msg').className = 'msg' + (kind ? ' ' + kind : ''); };
  const RESEND_S = 60;
  let email = '';
  let timer = null;

  if (!P.configured()) { msg('The portal is not configured yet.', 'err'); $('send').disabled = true; return; }
  if (P.session()) { location.replace('app.html'); return; }

  function showCode() {
    $('step-email').hidden = true;
    $('step-code').hidden = false;
    $('sent-to').textContent = 'If ' + email + ' has access, a code is on its way. It is valid for ' + (C.codeMinutes || 10) + ' minutes.';
    $('code').value = '';
    $('code').focus();
    cooldown();
  }

  function cooldown() {
    let left = RESEND_S;
    const b = $('resend');
    b.disabled = true;
    clearInterval(timer);
    const tick = () => {
      if (left <= 0) { clearInterval(timer); b.disabled = false; b.textContent = 'Send a new code'; return; }
      b.textContent = 'Send a new code (' + left + ' s)';
      left -= 1;
    };
    tick();
    timer = setInterval(tick, 1000);
  }

  function explain(e) {
    if (e.status === 0) return 'No connection. Please check your network and try again.';
    if (e.status === 429) return 'Too many attempts. Please wait a few minutes and try again.';
    return 'Something went wrong. Please try again, or write to info@lumina-energy.eu.';
  }

  async function send() {
    msg('Sending...');
    $('send').disabled = true;
    try {
      await P.sendCode(email);
      msg('');
      showCode();
    } catch (e) {
      msg(explain(e), 'err');
    } finally {
      $('send').disabled = false;
    }
  }

  $('step-email').addEventListener('submit', ev => {
    ev.preventDefault();
    email = $('email').value.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { msg('Please enter a valid e-mail address.', 'err'); $('email').focus(); return; }
    send();
  });

  $('step-code').addEventListener('submit', async ev => {
    ev.preventDefault();
    const code = $('code').value.replace(/\D/g, '');
    if (code.length < 6) { msg('Please enter the code from the e-mail.', 'err'); $('code').focus(); return; }
    msg('Checking the code...');
    $('verify').disabled = true;
    try {
      await P.verifyCode(email, code);
      location.replace('app.html');
    } catch (e) {
      $('verify').disabled = false;
      if (e.status === 0 || e.status === 429) msg(explain(e), 'err');
      else msg('The code is wrong or has expired. Please check it, or ask for a new one.', 'err');
      $('code').select();
    }
  });

  $('resend').addEventListener('click', async () => {
    try { await P.sendCode(email); msg('A new code is on its way.', 'ok'); cooldown(); }
    catch (e) { msg(explain(e), 'err'); }
  });

  $('other').addEventListener('click', () => {
    clearInterval(timer);
    $('step-code').hidden = true;
    $('step-email').hidden = false;
    msg('');
    $('email').focus();
  });

  $('email').focus();
})();
