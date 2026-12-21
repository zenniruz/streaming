'use strict';
/**
 * The three apps the launcher offers.
 * pkg      – primary Android package name (used in /stream/<device>/<package>
 *            links, which make ws-scrcpy launch the app on its own virtual
 *            display)
 * pkgs     – every acceptable package name for this app. The official
 *            Telegram direct APK (telegram.org/dl/android/apk) ships as the
 *            "web" variant org.telegram.messenger.web — accept both.
 * abi      – what the official APK ships; "arm-only" will not install on an
 *            x86_64 redroid without ARM translation (see README)
 */
module.exports = [
  {
    id: 'whatsapp',
    name: 'WhatsApp',
    pkg: 'com.whatsapp',
    pkgs: ['com.whatsapp'],
    abi: 'universal',
    color: '#25D366',
    tagline: 'Chats & calls',
    note: 'Official APK ships arm64 + x86 + x86_64 — runs natively everywhere.',
    icon: 'whatsapp',
  },
  {
    id: 'telegram',
    name: 'Telegram',
    pkg: 'org.telegram.messenger',
    pkgs: ['org.telegram.messenger', 'org.telegram.messenger.web'],
    abi: 'universal',
    color: '#2AABEE',
    tagline: 'Fast cloud messenger',
    note: 'Official APK is universal; the direct download is the ".web" variant — both accepted.',
    icon: 'telegram',
  },
  {
    id: 'textplus',
    name: 'TextPlus',
    pkg: 'com.gogii.textplus',
    pkgs: ['com.gogii.textplus'],
    abi: 'arm-only',
    color: '#7E5BEF',
    tagline: 'Free US number · texts & calls',
    note: 'Second US line — XAPK (armeabi-v7a) installed as splits; ARM box runs it natively.',
    icon: 'textplus',
  },
  {
    id: 'zangi',
    name: 'Zangi',
    pkg: 'com.beint.zangi',
    pkgs: ['com.beint.zangi'],
    abi: 'arm-only',
    color: '#12B886',
    tagline: 'Private messenger',
    note: 'ARM-only APK: needs an ARM (Graviton) instance or ARM translation.',
    icon: 'zangi',
  },
];
