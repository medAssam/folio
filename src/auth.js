import { supabase } from './lib/supabase.js'

document.body.insertAdjacentHTML('beforeend', `
  <div id="authScreen">
    <div class="auth-card">

      <button id="closeAuth" type="button"
        style="float:right;background:none;color:white;font-size:22px;padding:0">
        ×
      </button>

      <img class="auth-logo" src="${import.meta.env.BASE_URL}folio-logo.png" alt="">

      <h1>Folio</h1>
      <p class="auth-subtitle">Your documents. Anywhere.</p>

      <div id="authForm">
        <h2 id="authTitle">Welcome back</h2>

        <p id="authDescription">
          Sign in to access your workspace.
        </p>

        <form id="emailForm">
          <label>Email address</label>
          <input type="email" id="authEmail"
            placeholder="you@example.com" required>

          <label>Password</label>
          <input type="password" id="authPassword"
            placeholder="Enter your password"
            required minlength="6">

          <button type="submit" id="emailButton">
            Sign In
          </button>
        </form>

        <div class="auth-divider"><span>OR</span></div>

        <button id="googleButton" type="button">
          Continue with Google
        </button>

        <p id="authMessage"></p>

        <p class="auth-switch">
          <span id="switchText">Don't have an account?</span>
          <button id="switchMode" type="button">Create account</button>
        </p>
      </div>

      <button id="skipAuth" type="button" class="auth-skip">
        Continue without an account
      </button>

      <p class="auth-footer">
        Signing in is optional. Your files always stay on this computer.
      </p>
    </div>
  </div>
`)

const authScreen = document.querySelector('#authScreen')
const emailForm = document.querySelector('#emailForm')
const emailButton = document.querySelector('#emailButton')
const googleButton = document.querySelector('#googleButton')
const authMessage = document.querySelector('#authMessage')
const switchMode = document.querySelector('#switchMode')

// Sign-in is optional: the screen only appears when the user clicks the account button.
authScreen.hidden = true

// Google sign-in redirects back to a web address, which a desktop window (file://) can't receive.
const isDesktop = !!window.pdfStation
if (isDesktop) {
  googleButton.hidden = true
  document.querySelector('.auth-divider').hidden = true
}

let currentUser = null

window.openAuthModal = function() {
  authMessage.textContent = ''
  authScreen.hidden = false
  authScreen.style.display = 'flex'
  document.querySelector('#authEmail').focus()
}

const closeAuth = function() {
  authScreen.hidden = true
}
document.querySelector('#closeAuth').onclick = closeAuth
document.querySelector('#skipAuth').onclick = closeAuth
authScreen.addEventListener('mousedown', e => { if (e.target === authScreen) closeAuth() })
authScreen.addEventListener('keydown', e => { if (e.key === 'Escape') closeAuth() })

// used by the account button in main.js
window.authUser = () => currentUser
window.signOut = async function() {
  const { error } = await supabase.auth.signOut()
  if (error) throw error
}
let isRegistering = false

switchMode.addEventListener('click', function() {
  isRegistering = !isRegistering

  document.querySelector('#authTitle').textContent =
    isRegistering ? 'Create your account' : 'Welcome back'

  document.querySelector('#authDescription').textContent =
    isRegistering
      ? 'Create your personal Folio workspace.'
      : 'Sign in to access your workspace.'

  emailButton.textContent =
    isRegistering ? 'Create Account' : 'Sign In'

  document.querySelector('#switchText').textContent =
    isRegistering ? 'Already have an account?' : "Don't have an account?"

  switchMode.textContent =
    isRegistering ? 'Sign in' : 'Create account'

  authMessage.textContent = ''
})

emailForm.addEventListener('submit', async function(event) {
  event.preventDefault()

  const email = document.querySelector('#authEmail').value.trim()
  const password = document.querySelector('#authPassword').value

  emailButton.disabled = true
  authMessage.textContent = 'Please wait...'

  try {
    let result

    if (isRegistering) {
      result = await supabase.auth.signUp({ email, password })
    } else {
      result = await supabase.auth.signInWithPassword({ email, password })
    }

    if (result.error) throw result.error

    if (isRegistering && !result.data.session) {
      authMessage.textContent =
        'Account created! Check your email to confirm your account.'
    }
  } catch (error) {
    authMessage.textContent = error.message
  } finally {
    emailButton.disabled = false
  }
})

googleButton.addEventListener('click', async function() {
  googleButton.disabled = true
  authMessage.textContent = 'Connecting to Google...'

  try {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.origin
      }
    })

    if (error) throw error
  } catch (error) {
    authMessage.textContent = error.message
    googleButton.disabled = false
  }
})

function updateAccount(user) {
  currentUser = user
  const button = document.querySelector('#accountButton')
  if (!button) return

  // keep the SVG icon; only change state and tooltip
  button.classList.toggle('signed-in', !!user)
  button.dataset.tip = user ? 'Signed in as ' + user.email : 'Sign in'
  button.setAttribute('aria-label', button.dataset.tip)
}

window.refreshAccountButton = async function() {
  const { data } = await supabase.auth.getSession()
  updateAccount(data.session?.user || null)
}
supabase.auth.onAuthStateChange(function(event, session) {
  updateAccount(session?.user || null)

  // Login is optional. Never block the dashboard.
  if (session || event === 'SIGNED_OUT') {
    authScreen.hidden = true
  }
})

window.refreshAccountButton()