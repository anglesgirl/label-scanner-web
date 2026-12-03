// 登录守卫：每个数据页都引入本文件。
// 打开页面即查 /api/auth/me：未登录跳登录页；已登录在 #auth-line 显示用户名 + 退出。

(function () {
  function authLine() { return document.getElementById("auth-line"); }
  fetch("/api/auth/me").then(function (r) {
    if (r.status === 401) {
      location.href = "/login.html?next=" + encodeURIComponent(location.pathname);
      return null;
    }
    return r.json();
  }).then(function (j) {
    if (!j || !j.ok) return;
    var el = authLine();
    if (!el) return;
    el.innerHTML = "";
    var u = document.createElement("span");
    u.textContent = "已登录 · " + j.username + " · ";
    var a = document.createElement("a");
    a.href = "/api/auth/logout";
    a.textContent = "退出";
    el.appendChild(u);
    el.appendChild(a);
  }).catch(function () {});
})();
