/* In the board page when the installed app holds it: google.script.run goes to the app, which keeps working without a connection */
(function(){
  const make = (ok, no) => new Proxy({}, {get:(_, name) => name==="withSuccessHandler" ? f => make(f, no) : name==="withFailureHandler" ? f => make(ok, f)
    : (...args) => { window.parent.boardHost(String(name), JSON.parse(JSON.stringify(args))).then(a => ok && ok(a), e => no && no(e)); }});
  window.google = {script:{run:make()}};
})();
