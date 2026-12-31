/* Synchronous pre-paint theme + accent application. Runs before React mount; zero flash, zero external requests. */
(function () {
  try {
    var mode = localStorage.getItem('docnum.theme') || 'system'
    if (mode !== 'light' && mode !== 'dark' && mode !== 'system') mode = 'system'
    var dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
    var resolved = mode === 'system' ? (dark ? 'dark' : 'light') : mode
    var root = document.documentElement
    root.setAttribute('data-theme', resolved)
    root.setAttribute('data-theme-mode', mode)
    root.style.colorScheme = resolved

    var vars = [
      '--primary', '--primary-hover', '--primary-soft', '--primary-ring',
      '--primary-btn-bg', '--primary-btn-bg-hover', '--primary-btn-fg',
      '--badge-primary-fg', '--badge-primary-bg', '--row-hover',
      '--glow-1', '--glow-2', '--glow-3', '--glow-1-end', '--glow-2-end', '--page-gradient'
    ]
    var PRESET_PALETTES = {"#2563eb":{"color":"#2563eb","light":{"--primary":"#1d4ed8","--primary-hover":"#1e40af","--primary-soft":"rgba(37, 99, 235, 0.10)","--primary-ring":"rgba(37, 99, 235, 0.22)","--primary-btn-bg":"#2563eb","--primary-btn-bg-hover":"#1d4ed8","--primary-btn-fg":"#ffffff","--badge-primary-fg":"#1d4ed8","--badge-primary-bg":"#dbeafe","--row-hover":"rgba(37, 99, 235, 0.06)","--glow-1":"rgba(59, 130, 246, 0.22)","--glow-2":"rgba(99, 102, 241, 0.16)","--glow-3":"rgba(14, 165, 233, 0.16)","--glow-1-end":"rgba(59, 130, 246, 0)","--glow-2-end":"rgba(99, 102, 241, 0)","--page-gradient":"linear-gradient(135deg, #f5f7fb 0%, #eef2f9 45%, #e8eef8 100%)"},"dark":{"--primary":"#60a5fa","--primary-hover":"#93c5fd","--primary-soft":"rgba(96, 165, 250, 0.14)","--primary-ring":"rgba(96, 165, 250, 0.28)","--primary-btn-bg":"#60a5fa","--primary-btn-bg-hover":"#93c5fd","--primary-btn-fg":"#0b172a","--badge-primary-fg":"#93c5fd","--badge-primary-bg":"rgba(59, 130, 246, 0.20)","--row-hover":"rgba(96, 165, 250, 0.10)","--glow-1":"rgba(96, 165, 250, 0.09)","--glow-2":"rgba(129, 140, 248, 0.08)","--glow-3":"rgba(56, 189, 248, 0.07)","--glow-1-end":"rgba(96, 165, 250, 0)","--glow-2-end":"rgba(129, 140, 248, 0)","--page-gradient":"linear-gradient(135deg, #0b0f17 0%, #101725 45%, #131b2b 100%)"}},"#4f46e5":{"color":"#4f46e5","light":{"--primary":"#4f46e5","--primary-hover":"#3b32e0","--primary-soft":"#ecebfc","--primary-ring":"rgba(79, 70, 229, 0.24)","--primary-btn-bg":"#4f46e5","--primary-btn-bg-hover":"#4f46e5","--primary-btn-fg":"#ffffff","--badge-primary-fg":"#4f46e5","--badge-primary-bg":"#e6e5fb","--row-hover":"rgba(79, 70, 229, 0.06)","--glow-1":"rgba(79, 70, 229, 0.18)","--glow-2":"rgba(158, 78, 221, 0.13)","--glow-3":"rgba(74, 131, 225, 0.13)","--glow-1-end":"rgba(79, 70, 229, 0)","--glow-2-end":"rgba(158, 78, 221, 0)","--page-gradient":"linear-gradient(135deg, #f0f2fa 0%, #e6e9f8 45%, #e4e4f6 100%)"},"dark":{"--primary":"#908ef3","--primary-hover":"#b7b6f7","--primary-soft":"#202348","--primary-ring":"rgba(144, 142, 243, 0.32)","--primary-btn-bg":"#8684f2","--primary-btn-bg-hover":"#9f9df4","--primary-btn-fg":"#0b172a","--badge-primary-fg":"#908ef3","--badge-primary-bg":"#242554","--row-hover":"rgba(144, 142, 243, 0.1)","--glow-1":"rgba(134, 132, 242, 0.09)","--glow-2":"rgba(189, 132, 242, 0.08)","--glow-3":"rgba(132, 174, 242, 0.07)","--glow-1-end":"rgba(134, 132, 242, 0)","--glow-2-end":"rgba(189, 132, 242, 0)","--page-gradient":"linear-gradient(135deg, #0e121b 0%, #141b2b 45%, #181f33 100%)"}},"#0f766e":{"color":"#0f766e","light":{"--primary":"#0e716a","--primary-hover":"#0a5d5a","--primary-soft":"#e5f0ef","--primary-ring":"rgba(15, 118, 110, 0.24)","--primary-btn-bg":"#0f766e","--primary-btn-bg-hover":"#0d6c66","--primary-btn-fg":"#ffffff","--badge-primary-fg":"#0e716a","--badge-primary-bg":"#ddeceb","--row-hover":"rgba(15, 118, 110, 0.06)","--glow-1":"rgba(15, 118, 110, 0.18)","--glow-2":"rgba(20, 74, 113, 0.13)","--glow-3":"rgba(18, 115, 65, 0.13)","--glow-1-end":"rgba(15, 118, 110, 0)","--glow-2-end":"rgba(20, 74, 113, 0)","--page-gradient":"linear-gradient(135deg, #eef3f7 0%, #e3ecf2 45%, #dbe4f0 100%)"},"dark":{"--primary":"#1cada2","--primary-hover":"#25d1c6","--primary-soft":"#152b33","--primary-ring":"rgba(28, 173, 162, 0.32)","--primary-btn-bg":"#19a196","--primary-btn-bg-hover":"#1eb5aa","--primary-btn-fg":"#0b172a","--badge-primary-fg":"#1cada2","--badge-primary-bg":"#143137","--row-hover":"rgba(28, 173, 162, 0.1)","--glow-1":"rgba(25, 161, 150, 0.09)","--glow-2":"rgba(25, 104, 161, 0.08)","--glow-3":"rgba(25, 161, 96, 0.07)","--glow-1-end":"rgba(25, 161, 150, 0)","--glow-2-end":"rgba(25, 104, 161, 0)","--page-gradient":"linear-gradient(135deg, #0b121a 0%, #101c29 45%, #13202f 100%)"}},"#15803d":{"color":"#15803d","light":{"--primary":"#127437","--primary-hover":"#0d602d","--primary-soft":"#e5f1ea","--primary-ring":"rgba(21, 128, 61, 0.24)","--primary-btn-bg":"#15803d","--primary-btn-bg-hover":"#106c33","--primary-btn-fg":"#ffffff","--badge-primary-fg":"#127437","--badge-primary-bg":"#deede4","--row-hover":"rgba(21, 128, 61, 0.06)","--glow-1":"rgba(21, 128, 61, 0.18)","--glow-2":"rgba(26, 123, 111, 0.13)","--glow-3":"rgba(30, 125, 24, 0.13)","--glow-1-end":"rgba(21, 128, 61, 0)","--glow-2-end":"rgba(26, 123, 111, 0)","--page-gradient":"linear-gradient(135deg, #eef3f5 0%, #e3ecf0 45%, #dce7f0 100%)"},"dark":{"--primary":"#21b055","--primary-hover":"#32d76d","--primary-soft":"#162d2a","--primary-ring":"rgba(33, 176, 85, 0.32)","--primary-btn-bg":"#1ea44f","--primary-btn-bg-hover":"#24bc5b","--primary-btn-fg":"#0b172a","--badge-primary-fg":"#22b457","--badge-primary-bg":"#16332c","--row-hover":"rgba(33, 176, 85, 0.1)","--glow-1":"rgba(30, 164, 79, 0.09)","--glow-2":"rgba(30, 164, 146, 0.08)","--glow-3":"rgba(35, 164, 30, 0.07)","--glow-1-end":"rgba(30, 164, 79, 0)","--glow-2-end":"rgba(30, 164, 146, 0)","--page-gradient":"linear-gradient(135deg, #0b1218 0%, #111c26 45%, #13202c 100%)"}},"#dc2626":{"color":"#dc2626","light":{"--primary":"#c61e1e","--primary-hover":"#a61616","--primary-soft":"#fbe7e7","--primary-ring":"rgba(220, 38, 38, 0.24)","--primary-btn-bg":"#dc2626","--primary-btn-bg-hover":"#be1c1c","--primary-btn-fg":"#ffffff","--badge-primary-fg":"#c21d1d","--badge-primary-bg":"#fae1e1","--row-hover":"rgba(220, 38, 38, 0.06)","--glow-1":"rgba(220, 38, 38, 0.18)","--glow-2":"rgba(211, 129, 47, 0.13)","--glow-3":"rgba(215, 43, 117, 0.13)","--glow-1-end":"rgba(220, 38, 38, 0)","--glow-2-end":"rgba(211, 129, 47, 0)","--page-gradient":"linear-gradient(135deg, #f4f1f5 0%, #ede8ee 45%, #e7e7ec 100%)"},"dark":{"--primary":"#ee7373","--primary-hover":"#f6aaaa","--primary-soft":"#3a1d26","--primary-ring":"rgba(238, 115, 115, 0.32)","--primary-btn-bg":"#eb6464","--primary-btn-bg-hover":"#f18282","--primary-btn-fg":"#0b172a","--badge-primary-fg":"#ee7373","--badge-primary-bg":"#461e26","--row-hover":"rgba(238, 115, 115, 0.1)","--glow-1":"rgba(235, 100, 100, 0.09)","--glow-2":"rgba(235, 168, 100, 0.08)","--glow-3":"rgba(235, 100, 154, 0.07)","--glow-1-end":"rgba(235, 100, 100, 0)","--glow-2-end":"rgba(235, 168, 100, 0)","--page-gradient":"linear-gradient(135deg, #101119 0%, #171a27 45%, #1c1e2d 100%)"}},"#475569":{"color":"#475569","light":{"--primary":"#475569","--primary-hover":"#475569","--primary-soft":"#ebecef","--primary-ring":"rgba(71, 85, 105, 0.24)","--primary-btn-bg":"#475569","--primary-btn-bg-hover":"#475569","--primary-btn-fg":"#ffffff","--badge-primary-fg":"#475569","--badge-primary-bg":"#e5e7ea","--row-hover":"rgba(71, 85, 105, 0.06)","--glow-1":"rgba(71, 85, 105, 0.18)","--glow-2":"rgba(74, 70, 106, 0.13)","--glow-3":"rgba(70, 100, 106, 0.13)","--glow-1-end":"rgba(71, 85, 105, 0)","--glow-2-end":"rgba(74, 70, 106, 0)","--page-gradient":"linear-gradient(135deg, #f0f2f7 0%, #e6eaf2 45%, #dfe4ef 100%)"},"dark":{"--primary":"#8e9cb3","--primary-hover":"#b2c0cb","--primary-soft":"#1f2532","--primary-ring":"rgba(142, 156, 179, 0.32)","--primary-btn-bg":"#8290ab","--primary-btn-bg-hover":"#97a5b9","--primary-btn-fg":"#0b172a","--badge-primary-fg":"#8896af","--badge-primary-bg":"#222936","--row-hover":"rgba(142, 156, 179, 0.1)","--glow-1":"rgba(130, 144, 171, 0.09)","--glow-2":"rgba(136, 130, 171, 0.08)","--glow-3":"rgba(130, 161, 171, 0.07)","--glow-1-end":"rgba(130, 144, 171, 0)","--glow-2-end":"rgba(136, 130, 171, 0)","--page-gradient":"linear-gradient(135deg, #0e121a 0%, #141b29 45%, #172030 100%)"}}};
    var PRESET_IDS = {"#2563eb":"blue","#4f46e5":"indigo","#0f766e":"teal","#15803d":"green","#dc2626":"crimson","#475569":"slate"};
    var applyPalette = function (pal, color) {
      if (!pal) return
      for (var i = 0; i < vars.length; i++) {
        var k = vars[i]
        if (typeof pal[k] === 'string') root.style.setProperty(k, pal[k])
      }
      if (color) root.setAttribute('data-accent-color', color)
    }

    var savedColor = localStorage.getItem('docnum.accent') || '#2563eb'
    if (/^#([0-9a-fA-F]{6})$/.test(savedColor)) savedColor = savedColor.toLowerCase()
    var bundleRaw = localStorage.getItem('docnum.accentPalette')
    var applied = false
    if (bundleRaw) {
      try {
        var bundle = JSON.parse(bundleRaw)
        if (bundle && bundle.color === savedColor && bundle[resolved]) {
          applyPalette(bundle[resolved], savedColor)
          applied = true
        }
      } catch (e) {}
    }
    if (!applied) {
      // Default blue values already live in CSS; mark attribute for preset/custom inspection.
      if (PRESET_PALETTES[savedColor]) {
        applyPalette(PRESET_PALETTES[savedColor][resolved], savedColor)
      }
      root.setAttribute('data-accent-color', savedColor)
    }
    root.setAttribute('data-accent', PRESET_IDS[savedColor] || 'custom')

    if (window.matchMedia) {
      var mql = window.matchMedia('(prefers-color-scheme: dark)')
      var onChange = function () {
        if (root.getAttribute('data-theme-mode') === 'system') {
          var r = mql.matches ? 'dark' : 'light'
          root.setAttribute('data-theme', r)
          root.style.colorScheme = r
          try {
            var b2 = JSON.parse(localStorage.getItem('docnum.accentPalette') || 'null')
            if (b2 && b2.color === (localStorage.getItem('docnum.accent') || '#2563eb') && b2[r]) applyPalette(b2[r], b2.color)
          } catch (e2) {}
        }
      }
      if (mql.addEventListener) mql.addEventListener('change', onChange)
      else if (mql.addListener) mql.addListener(onChange)
    }
  } catch (e) {
    // Keep CSS defaults on any storage/privacy restriction.
  }
})()
