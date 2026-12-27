// Blastproof demo shop — tiny client-side store, no dependencies.
// Demo credentials are intentionally hardcoded for local E2E validation.
(function () {
  'use strict';

  var DEMO_EMAIL = 'demo@blastproof.dev';
  var DEMO_PASSWORD = 'demo123';
  // The store's own account, which sees what a shopper must not (auth.roles).
  var ADMIN_EMAIL = 'admin@blastproof.dev';
  var ADMIN_PASSWORD = 'admin123';
  var CART_KEY = 'blastproof-demo-cart';

  function getCart() {
    try {
      return JSON.parse(localStorage.getItem(CART_KEY) || '[]');
    } catch {
      return [];
    }
  }

  function setCart(items) {
    localStorage.setItem(CART_KEY, JSON.stringify(items));
  }

  function money(value) {
    return '$' + value.toFixed(2);
  }

  // --- phone menu: the main nav's links behind a button ----------------------
  // Built from the page's own nav, so every page gets the same links. CSS shows
  // it only under 600px and hides the inline nav there.
  var mainNav = document.querySelector('nav[aria-label="Main"]');
  if (mainNav) {
    var menu = document.createElement('nav');
    menu.className = 'phone-menu';
    menu.setAttribute('aria-label', 'Phone menu');
    var toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.textContent = 'Menu';
    toggle.setAttribute('aria-expanded', 'false');
    var links = document.createElement('ul');
    links.hidden = true;
    mainNav.querySelectorAll('a').forEach(function (link) {
      var item = document.createElement('li');
      item.appendChild(link.cloneNode(true));
      links.appendChild(item);
    });
    toggle.addEventListener('click', function () {
      links.hidden = !links.hidden;
      toggle.setAttribute('aria-expanded', String(!links.hidden));
    });
    menu.appendChild(toggle);
    menu.appendChild(links);
    mainNav.parentNode.insertBefore(menu, mainNav);
  }

  // --- home: add to cart -----------------------------------------------------
  document.querySelectorAll('[data-add-to-cart]').forEach(function (button) {
    button.addEventListener('click', function () {
      var cart = getCart();
      cart.push({ name: button.dataset.name, price: Number(button.dataset.price) });
      setCart(cart);
      var feedback = document.getElementById('cart-feedback');
      if (feedback) feedback.textContent = button.dataset.name + ' added to cart.';
    });
  });

  // --- session ------------------------------------------------------------------
  // A session in localStorage, so protected pages really are unreachable when
  // signed out. Playwright captures localStorage in its storage state, which is
  // what lets blastproof sign in once and reuse the session across tests.
  var SESSION_KEY = 'bp_session';

  function signIn(email) {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ email: email, at: Date.now() }));
  }

  function currentUser() {
    try {
      return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    } catch (error) {
      return null;
    }
  }

  // Protected pages bounce to the login form when there is no session.
  if (document.body.hasAttribute('data-requires-auth') && !currentUser()) {
    window.location.replace('login.html');
    return;
  }

  var whoami = document.getElementById('whoami');
  if (whoami) {
    var user = currentUser();
    if (user) whoami.textContent = user.email;
  }

  var logout = document.getElementById('logout');
  if (logout) {
    logout.addEventListener('click', function () {
      localStorage.removeItem(SESSION_KEY);
    });
  }

  // --- orders: refunds, for the store's own account only -----------------------
  var refund = document.getElementById('order-refund');
  if (refund) {
    var mayRefund = currentUser().email === ADMIN_EMAIL;
    refund.hidden = !mayRefund;
  }

  // --- login ------------------------------------------------------------------
  var loginForm = document.getElementById('login-form');
  if (loginForm) {
    loginForm.addEventListener('submit', function (event) {
      event.preventDefault();
      var email = document.getElementById('email').value.trim();
      var password = document.getElementById('password').value;
      var known =
        (email === DEMO_EMAIL && password === DEMO_PASSWORD) ||
        (email === ADMIN_EMAIL && password === ADMIN_PASSWORD);
      if (known) {
        signIn(email);
        window.location.href = 'account.html';
      } else {
        document.getElementById('login-error').hidden = false;
      }
    });
  }

  // --- support ------------------------------------------------------------------
  // The one flow with a genuine server round trip in this app (see
  // examples/demo-app/serve.mjs). The form POST is intercepted here rather than
  // left as a plain top-level navigation on purpose: Playwright's click() waits
  // out any navigation *it* directly triggers (confirmed empirically — a plain
  // <form method="post"> submit here would make click() itself absorb the
  // server delay, so the very next snapshot would already be settled and could
  // never reproduce the false-FAIL class from #25). Deferring the navigation to
  // a fetch().then() callback — the same shape login already uses via
  // `window.location.href`, but now with real network latency instead of an
  // instant synchronous check — is what makes the window observable: the click
  // returns immediately, and the redirect lands only once the delayed response
  // arrives, exactly like Gitea's POST -> [delay] -> 302 -> GET.
  var supportForm = document.getElementById('support-form');
  if (supportForm) {
    supportForm.addEventListener('submit', function (event) {
      event.preventDefault();
      fetch(supportForm.action, { method: 'POST', body: new FormData(supportForm) }).then(
        function (response) {
          window.location.href = response.url; // fetch follows the 302; response.url is the final page
        },
      );
    });
  }

  // --- returns ----------------------------------------------------------------
  // Shows the chosen photo's name beside the picker, as most upload controls
  // do. The page's word only: the confirmation the dogfood test checks is the
  // server's (design upload-a-file-the-test-declares, D8).
  var photo = document.getElementById('photo');
  if (photo) {
    photo.addEventListener('change', function () {
      var chosen = photo.files && photo.files[0];
      document.getElementById('photo-chosen').textContent = chosen ? 'Chosen: ' + chosen.name : 'No photo chosen';
    });
  }

  // --- calendar ---------------------------------------------------------------
  // A consent window, as an integration or a sign-in opens one (design
  // follow-a-new-tab, D9). The window tells the page that opened it, then
  // closes itself; the page changes only on that message.
  var connectCalendar = document.getElementById('connect-calendar');
  if (connectCalendar) {
    connectCalendar.addEventListener('click', function () {
      window.open('calendar-access.html', 'calendar-access', 'width=480,height=600');
    });
    window.addEventListener('message', function (event) {
      if (event.origin !== window.location.origin || event.data !== 'calendar-allowed') return;
      document.getElementById('calendar-status').textContent = 'Calendar connected';
    });
  }
  var calendarAllow = document.getElementById('calendar-allow');
  if (calendarAllow) {
    calendarAllow.addEventListener('click', function () {
      if (window.opener) window.opener.postMessage('calendar-allowed', window.location.origin);
      window.close();
    });
    document.getElementById('calendar-deny').addEventListener('click', function () {
      window.close();
    });
  }

  // --- reviews ----------------------------------------------------------------
  // Ten at a time, each batch when the end of the list comes into view (design
  // scroll-an-element-into-view, D6), so the later ones need a scroll.
  var reviewsList = document.getElementById('reviews');
  if (reviewsList) {
    var REVIEWS = [
      ['Ana Souza', 'Solid keys and a quiet click.'],
      ['Ben Carter', 'Arrived a day early.'],
      ['Chloe Martin', 'The keycaps feel premium.'],
      ['David Kim', 'Works fine with my laptop.'],
      ['Elena Rossi', 'A little loud for an office.'],
      ['Farid Haddad', 'Battery lasts for weeks.'],
      ['Grace Liu', 'Great value for the price.'],
      ['Hugo Weber', 'The box was dented, the keyboard was not.'],
      ['Isla Brown', 'My second one, bought as a gift.'],
      ['Jonas Berg', 'The cable is too short.'],
      ['Kara Novak', 'Typing feels effortless.'],
      ['Liam Walsh', 'Setup took a minute.'],
      ['Mei Tanaka', 'The backlight is even.'],
      ['Nadia Petrova', 'Customer support answered the same day.'],
      ['Omar Farouk', 'Sturdy and heavy, in a good way.'],
      ['Paula Gomez', 'The legs could be taller.'],
      ['Quentin Moreau', 'Pairs with three devices.'],
      ['Rosa Lima', 'The space bar rattles a bit.'],
      ['Sam Okafor', 'Exactly as described.'],
      ['Tara Singh', 'Cleaned it easily.'],
      ['Umar Rashid', 'Good for long coding sessions.'],
      ['Vera Holm', 'Wish it came in white.'],
      ['Wes Turner', 'Replaced my old one without regret.'],
      ['Priya Raman', 'It survived a coffee spill.'],
      ['Yusuf Demir', 'The keys are a bit stiff at first.'],
      ['Zoe Adams', 'Compact enough for travel.'],
      ['Arjun Mehta', 'No lag over Bluetooth.'],
      ['Bianca Costa', 'The function row is handy.'],
      ['Carlos Ruiz', 'Stopped working after a year.'],
      ['Dana Levi', 'Would buy again.'],
    ];
    var REVIEW_BATCH = 10;
    var reviewsLimit = REVIEWS.length;
    var reviewsShown = 0;
    var reviewsLoading = false;
    function moreReviews() {
      REVIEWS.slice(reviewsShown, Math.min(reviewsShown + REVIEW_BATCH, reviewsLimit)).forEach(function (review) {
        var li = document.createElement('li');
        li.style.padding = '12px 0';
        li.textContent = review[0] + ': ' + review[1];
        reviewsList.appendChild(li);
      });
      reviewsShown = reviewsList.children.length;
      reviewsLoading = false;
    }
    moreReviews();
    new IntersectionObserver(
      function (entries) {
        if (reviewsLoading || reviewsShown >= reviewsLimit) return;
        if (!entries.some(function (entry) { return entry.isIntersecting; })) return;
        reviewsLoading = true;
        setTimeout(moreReviews, 150);
      },
      { root: document.getElementById('reviews-box') },
    ).observe(document.getElementById('reviews-end'));
  }

  // --- cart -------------------------------------------------------------------
  var cartList = document.getElementById('cart-items');
  if (cartList) {
    var discount = 0;

    function render() {
      var cart = getCart();
      var subtotal = cart.reduce(function (sum, item) {
        return sum + item.price;
      }, 0);

      cartList.innerHTML = '';
      cart.forEach(function (item, index) {
        var li = document.createElement('li');
        li.textContent = item.name + ' — ' + money(item.price) + ' ';
        // A native confirm, so the dogfood suite covers one (openspec change
        // answer-native-dialogs).
        var remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = 'Remove';
        remove.setAttribute('aria-label', 'Remove ' + item.name);
        remove.addEventListener('click', function () {
          var removing = window.confirm('Remove ' + item.name + ' from the cart?');
          if (!removing) return;
          var items = getCart();
          items.splice(index, 1);
          setCart(items);
          render();
        });
        li.appendChild(remove);
        cartList.appendChild(li);
      });
      document.getElementById('cart-empty').hidden = cart.length > 0;

      document.getElementById('subtotal').textContent = money(subtotal);
      document.getElementById('discount-row').hidden = discount === 0;
      document.getElementById('discount').textContent = '-' + money(discount);
      document.getElementById('total').textContent = money(Math.max(0, subtotal - discount));
    }

    var promoForm = document.getElementById('promo-form');
    promoForm.addEventListener('submit', function (event) {
      event.preventDefault();
      var code = document.getElementById('promo-code').value.trim().toUpperCase();
      var feedback = document.getElementById('promo-feedback');
      var subtotal = getCart().reduce(function (sum, item) {
        return sum + item.price;
      }, 0);
      if (code === 'SAVE20') {
        discount = subtotal * 0.2;
        feedback.textContent = 'Promo code SAVE20 applied: 20% off.';
      } else {
        discount = 0;
        feedback.textContent = 'Unknown promo code "' + code + '".';
      }
      render();
    });

    render();
  }
})();
