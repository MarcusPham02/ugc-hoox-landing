/**
 * UGC Hoox - Form Handler
 * FAQ accordion + the #contact waitlist form.
 *
 * The waitlist form POSTs JSON to ONE Supabase Edge Function,
 * supabase/functions/waitlist-signup, which validates, rejects duplicates and
 * stores the row. The page never talks to the `waitlist` table directly: the
 * table has RLS on with no policies, so nothing but the function can read or
 * write it. The page sends NO Supabase key; every key lives in Supabase
 * function secrets.
 *
 * Set window.SUPABASE_URL in index.html (the block just above the JS
 * includes) — the only Supabase value the page knows. With the placeholder
 * left in, submit fails with the generic error.
 */

(function() {
  'use strict';

  // ========== FAQ ACCORDION ==========

  /**
   * Initializes the FAQ accordion functionality
   */
  function initAccordion() {
    const questionItems = document.querySelectorAll('.question-item');

    if (questionItems.length === 0) {
      console.warn('No question items found');
      return;
    }

    questionItems.forEach(item => {
      const header = item.querySelector('.question-header');
      const toggleIcon = item.querySelector('.toggle-icon');

      if (!header) return;

      // Add click handler to the header
      header.addEventListener('click', () => {
        toggleAccordionItem(item);
      });

      // Ensure toggle icon doesn't double-trigger
      if (toggleIcon) {
        toggleIcon.addEventListener('click', (e) => {
          e.stopPropagation();
          toggleAccordionItem(item);
        });
      }
    });

    console.log(`Initialized ${questionItems.length} FAQ accordion items`);
  }

  /**
   * Toggles an accordion item open/closed
   */
  function toggleAccordionItem(item) {
    const isActive = item.classList.contains('active');

    // Optional: Close other items (remove if you want multiple items open)
    // closeAllAccordionItems();

    if (isActive) {
      // Close this item
      item.classList.remove('active');
    } else {
      // Open this item
      item.classList.add('active');

      // Smooth scroll to make sure the opened item is visible
      setTimeout(() => {
        const header = document.getElementById('header');
        const headerHeight = header ? header.offsetHeight : 0;
        const itemTop = item.offsetTop - headerHeight - 20;
        const currentScroll = window.scrollY;

        // Only scroll if the item is not fully visible
        if (currentScroll > itemTop) {
          window.scrollTo({
            top: itemTop,
            behavior: 'smooth'
          });
        }
      }, 300); // Wait for accordion animation
    }
  }

  /**
   * Closes all accordion items (optional - for single-open mode)
   */
  function closeAllAccordionItems() {
    const questionItems = document.querySelectorAll('.question-item');

    questionItems.forEach(item => {
      item.classList.remove('active');
    });
  }

  // ========== SUPABASE CLIENT ==========

  var SIGNUP_FUNCTION = 'waitlist-signup';
  var VIEW_FUNCTION = 'ab-view';

  /**
   * <project origin>/functions/v1/<name>, or null when window.SUPABASE_URL is
   * missing / still the placeholder / not a URL. Only the origin of the pasted
   * URL is used, so a trailing "/rest/v1/" or slash is harmless.
   */
  function functionUrl(name) {
    var url = window.SUPABASE_URL;
    if (!url || url === 'YOUR_SUPABASE_URL') return null;
    try {
      return new URL(url).origin + '/functions/v1/' + name;
    } catch (e) {
      return null;
    }
  }

  /**
   * Counts this visitor once for the A/B test: only when the <head> script has
   * just assigned (and stored) their variant. Fire-and-forget; failures are
   * ignored so the page never notices.
   */
  function recordAbView() {
    var variant = window.__abVariant;
    var endpoint = functionUrl(VIEW_FUNCTION);
    if (!window.__abNewVisitor || (variant !== 'A' && variant !== 'B') || !endpoint) return;
    try {
      fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ variant: variant }),
        keepalive: true
      }).catch(function() {});
    } catch (e) { /* ignore */ }
  }

  /**
   * POSTs one signup to the waitlist-signup Edge Function.
   * The page sends NO Supabase key: every key lives in Supabase function
   * secrets and is used only inside the function.
   * Resolves with { status, body } for any HTTP answer; rejects only when the
   * project URL is missing or the network fails.
   */
  function submitSignup(payload) {
    var endpoint = functionUrl(SIGNUP_FUNCTION);
    if (!endpoint) {
      return Promise.reject(new Error(
        'Supabase is not configured: set window.SUPABASE_URL in index.html to the project URL.'
      ));
    }

    return fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function(res) {
      return res.json().catch(function() { return {}; }).then(function(body) {
        return { status: res.status, body: body };
      });
    });
  }

  // ========== CONTACT FORM ==========

  /**
   * Initializes the contact form functionality
   */
  function initContactForm() {
    var contactForm = document.getElementById('contactForm');

    if (!contactForm) {
      console.warn('Contact form not found');
      return;
    }

    contactForm.addEventListener('submit', handleFormSubmit);

    // Add real-time validation
    var inputs = contactForm.querySelectorAll('.form-input, .form-textarea');
    inputs.forEach(function(input) {
      input.addEventListener('blur', function() { validateField(input); });
      input.addEventListener('input', function() { clearFieldError(input); });
    });

    console.log('Contact form initialized');
  }

  /**
   * Handles waitlist form submission: one POST to the waitlist-signup Edge
   * Function. 200 = stored, 409 = already on the list, 400 = a field failed
   * the server's checks (its name comes back as body.field).
   */
  function handleFormSubmit(e) {
    e.preventDefault();

    var form = e.target;

    // Honeypot filled → almost certainly a bot. Pretend it worked, send nothing.
    if (form.elements['website'] && form.elements['website'].value) {
      showFormMessage('You\'re on the list! Check your inbox for a confirmation.', 'success');
      form.reset();
      return;
    }

    var isValid = true;
    ['name', 'email'].forEach(function(fieldName) {
      if (!validateField(form.elements[fieldName])) {
        isValid = false;
      }
    });

    if (!isValid) {
      showFormMessage('Please fix the errors above.', 'error');
      return;
    }

    // Show loading state
    var submitBtn = form.querySelector('button[type="submit"]');
    var originalBtnText = submitBtn.innerHTML;
    submitBtn.innerHTML = '<span class="btn-loader"><span class="dot"></span><span class="dot"></span><span class="dot"></span></span> Sending...';
    submitBtn.disabled = true;

    var f = form.elements;
    var name    = f['name'].value.trim();
    var email   = f['email'].value.trim().toLowerCase();
    var variant = (f['variant'] ? f['variant'].value : '').trim();

    submitSignup({ name: name, email: email, variant: variant, website: f['website'] ? f['website'].value : '' })
      .then(function(result) {
        if (result.status === 409) {
          showFormMessage('You\'re already on the list. We\'ll be in touch soon.', 'success');
          return;
        }
        if (result.status === 429) {
          showFormMessage('Too many signups right now. Please try again later.', 'error');
          return;
        }
        if (result.status === 400 && result.body && f[result.body.field]) {
          showFieldError(f[result.body.field], 'Please check this field.');
          showFormMessage('Please fix the errors above.', 'error');
          return;
        }
        if (result.status !== 200) {
          throw new Error('Signup failed with HTTP ' + result.status);
        }

        showFormMessage('You\'re on the list!', 'success');
        form.reset();

        // Clear success styling from fields
        var inputs = form.querySelectorAll('.form-input, .form-textarea');
        inputs.forEach(function(input) { input.classList.remove('success'); });

        setTimeout(hideFormMessage, 6000);
      })
      .catch(function(err) {
        console.error('Waitlist signup failed:', err);
        showFormMessage('Oops! Something went wrong. Please try again in a moment.', 'error');
      })
      .finally(function() {
        submitBtn.innerHTML = originalBtnText;
        submitBtn.disabled = false;
      });
  }

  /**
   * Validates a form field
   */
  function validateField(field) {
    const value = field.value.trim();
    const fieldName = field.name;
    let isValid = true;
    let errorMessage = '';

    // Remove previous error state
    clearFieldError(field);

    // Required field validation — only for fields marked `required` in the HTML.
    // Optional fields may be left blank.
    if (!value && field.required) {
      isValid = false;
      errorMessage = 'This field is required.';
    }

    // Email validation
    if (fieldName === 'email' && value) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(value)) {
        isValid = false;
        errorMessage = 'Please enter a valid email address.';
      }
    }

    // Name validation (minimum length)
    if (fieldName === 'name' && value && value.length < 2) {
      isValid = false;
      errorMessage = 'Name must be at least 2 characters.';
    }

    // Show error if invalid
    if (!isValid) {
      showFieldError(field, errorMessage);
    } else if (value) {
      // Only mark a field "success" when it actually has a value, so an empty
      // optional field doesn't turn green on blur.
      field.classList.add('success');
      field.classList.remove('error');
    }

    return isValid;
  }

  /**
   * Shows an error for a specific field
   */
  function showFieldError(field, message) {
    field.classList.add('error');
    field.classList.remove('success');

    // Create or update error message
    let errorElement = field.parentElement.querySelector('.field-error');

    if (!errorElement) {
      errorElement = document.createElement('div');
      errorElement.classList.add('field-error');
      errorElement.style.color = 'var(--accent-red)';
      errorElement.style.fontSize = 'var(--text-sm)';
      errorElement.style.marginTop = 'var(--space-xs)';
      field.parentElement.appendChild(errorElement);
    }

    errorElement.textContent = message;
  }

  /**
   * Clears error state from a field
   */
  function clearFieldError(field) {
    field.classList.remove('error');

    const errorElement = field.parentElement.querySelector('.field-error');
    if (errorElement) {
      errorElement.remove();
    }
  }

  /**
   * Shows a form-level message
   */
  function showFormMessage(message, type) {
    const formMessage = document.getElementById('formMessage');

    if (!formMessage) return;

    formMessage.textContent = message;
    formMessage.className = 'form-message ' + type;
    formMessage.style.display = 'block';
  }

  /**
   * Hides the form message
   */
  function hideFormMessage() {
    const formMessage = document.getElementById('formMessage');

    if (!formMessage) return;

    formMessage.style.display = 'none';
    formMessage.textContent = '';
    formMessage.className = 'form-message';
  }

  // ========== ADDITIONAL FEATURES ==========

  /**
   * Auto-expands textarea as user types
   */
  function initAutoExpandTextarea() {
    const textareas = document.querySelectorAll('.form-textarea, .demo-textarea');

    textareas.forEach(textarea => {
      // Set initial height
      adjustTextareaHeight(textarea);

      // Adjust on input
      textarea.addEventListener('input', () => {
        adjustTextareaHeight(textarea);
      });
    });
  }

  /**
   * Adjusts textarea height based on content
   */
  function adjustTextareaHeight(textarea) {
    // Reset height to auto to get the correct scrollHeight
    textarea.style.height = 'auto';

    // Set new height (with max limit)
    const maxHeight = 400; // Maximum height in pixels
    const newHeight = Math.min(textarea.scrollHeight, maxHeight);

    textarea.style.height = newHeight + 'px';
  }

  // ========== INITIALIZATION ==========

  /**
   * Initialize all form-related features
   */
  function init() {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
      return;
    }

    console.log('Initializing form handlers...');

    initAccordion();
    initContactForm();
    recordAbView();
    initAutoExpandTextarea();

    console.log('Form handlers initialization complete!');
  }

  // Start initialization
  init();

})();
