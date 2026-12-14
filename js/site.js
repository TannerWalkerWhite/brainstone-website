(function () {
  var toggle = document.querySelector(".nav-toggle");
  var nav = document.querySelector(".site-nav");
  var dd = document.querySelector(".nav-dropdown");
  var ddBtn = dd && dd.querySelector(".nav-dd-toggle");
  var ddMenu = ddBtn && document.getElementById(ddBtn.getAttribute("aria-controls"));
  var desktop = window.matchMedia("(min-width: 721px)");
  var hoverOpened = false;
  var closeTimer = null;

  function setDropdown(open) {
    if (!dd) return;
    dd.classList.toggle("open", open);
    ddBtn.setAttribute("aria-expanded", open ? "true" : "false");
    if (!open) hoverOpened = false;
  }
  function isOpen() { return ddBtn && ddBtn.getAttribute("aria-expanded") === "true"; }

  if (toggle && nav) {
    toggle.addEventListener("click", function () {
      var open = nav.classList.toggle("open");
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      // On a service page, show the services group already expanded in the mobile menu.
      setDropdown(open && !!ddBtn && ddBtn.hasAttribute("aria-current"));
    });
  }

  if (!dd || !ddBtn || !ddMenu) return;

  // Click, Enter and Space (native button behavior) toggle the menu.
  ddBtn.addEventListener("click", function () {
    if (hoverOpened) { hoverOpened = false; return; } // hover opened it; a click keeps it open
    setDropdown(!isOpen());
  });

  ddBtn.addEventListener("keydown", function (e) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setDropdown(true);
      var first = ddMenu.querySelector("a");
      if (first) first.focus();
    }
  });

  dd.addEventListener("keydown", function (e) {
    if ((e.key === "Escape" || e.key === "Esc") && isOpen()) {
      e.preventDefault();
      e.stopPropagation();
      setDropdown(false);
      ddBtn.focus();
    }
  });

  // Tabbing out of the group closes it.
  dd.addEventListener("focusout", function (e) {
    if (e.relatedTarget && !dd.contains(e.relatedTarget) && desktop.matches) setDropdown(false);
  });

  // Click outside closes it.
  document.addEventListener("click", function (e) {
    if (isOpen() && !dd.contains(e.target) && desktop.matches) setDropdown(false);
  });

  // Hover opens it on desktop.
  dd.addEventListener("pointerenter", function (e) {
    if (!desktop.matches || e.pointerType !== "mouse") return;
    clearTimeout(closeTimer);
    if (!isOpen()) { setDropdown(true); hoverOpened = true; }
  });
  dd.addEventListener("pointerleave", function (e) {
    if (!desktop.matches || e.pointerType !== "mouse") return;
    clearTimeout(closeTimer);
    closeTimer = setTimeout(function () { setDropdown(false); }, 200);
  });

  // Switching between desktop and mobile layouts resets the menu.
  var reset = function () { setDropdown(false); };
  if (desktop.addEventListener) desktop.addEventListener("change", reset);
  else if (desktop.addListener) desktop.addListener(reset);
})();
