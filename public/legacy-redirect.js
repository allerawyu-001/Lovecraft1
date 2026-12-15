// Existing invitation links look like https://<site>/#invite=<token>, and the dashboard preview
// used /#preview=<screen>. The recipient app now lives at /journey, so forward those links there.
// location.replace keeps the #fragment (it is never sent to a server) and leaves no extra history entry.
(function () {
  var hash = location.hash;
  if (hash.length > 1 && (new URLSearchParams(hash.slice(1)).has("invite") || /^#preview=/.test(hash))) {
    location.replace("/journey" + hash);
  }
})();
