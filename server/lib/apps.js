'use strict';
/**
 * The three apps the launcher offers.
 * pkg     – Android package name (used in /stream/<device>/<package> links,
 *           which make ws-scrcpy launch the app on its own virtual display)
 * abi     – what the official APK ships; "arm-only" will not install on an
 *           x86_64 redroid without ARM translation (see README)
 */
module.exports = [
  {
    id: 'whatsapp',
    name: 'WhatsApp',
    pkg: 'com.whatsapp',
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
    abi: 'universal',
    color: '#2AABEE',
    tagline: 'Fast cloud messenger',
    note: 'Official APK is universal (arm + x86).',
    icon: 'telegram',
  },
  {
    id: 'zangi',
    name: 'Zangi',
    pkg: 'com.beint.zangi',
    abi: 'arm-only',
    color: '#12B886',
    tagline: 'Private messenger',
    note: 'ARM-only APK: needs an ARM (Graviton) instance or ARM translation.',
    icon: 'zangi',
  },
];
