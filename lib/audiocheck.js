'use strict';
/*
 * Audio check: is every audio-only source (a Discord call capture carrying the casters, a microphone) heard on
 * every scene the stream uses?
 *
 * OBS plays a source only on scenes that contain it. The recorder makes its own scenes (Starting Soon, BRB, End,
 * Casters, Replay) with its pages in them, so a casters' Discord capture that lives in the gameplay scene alone
 * goes silent each time one of those goes live, replays included (Fall Finals, Dec 5, 2026). OBS's global audio
 * devices (Settings, Audio: Desktop Audio, Mic/Aux) play everywhere and are left out here; an Application Audio
 * Capture can only be a scene source, so it has to be in every scene.
 *
 * check() reads the stream scenes (nested scenes and groups included, hidden items not counted) and reports each
 * audio-only source with the stream scenes it is missing from and whether it is muted. addToScenes() puts a
 * source into scenes as one more item of the same source, so its volume, filters and mute stay shared.
 */
const AUDIO_ONLY = /^(wasapi_input_capture|wasapi_output_capture|wasapi_process_output_capture|coreaudio_input_capture|coreaudio_output_capture|sck_audio_capture|pulse_input_capture|pulse_output_capture|alsa_input_capture|jack_output_capture)$/;

// Every enabled audio-only input heard in a scene, looking inside nested scenes and groups.
async function heardIn(obs, sceneName, seen = new Set(), group = false) {
  if (seen.has(sceneName)) return new Map();
  seen.add(sceneName);
  const out = new Map();
  let items = [];
  try {
    items = (await obs.request(group ? 'GetGroupSceneItemList' : 'GetSceneItemList', { sceneName })).sceneItems || [];
  } catch { return out; }
  for (const it of items) {
    if (it.sceneItemEnabled === false) continue;
    if (it.isGroup) {
      for (const [k, v] of await heardIn(obs, it.sourceName, seen, true)) out.set(k, v);
    } else if (it.sourceType === 'OBS_SOURCE_TYPE_SCENE') {
      for (const [k, v] of await heardIn(obs, it.sourceName, seen)) out.set(k, v);
    } else if (AUDIO_ONLY.test(it.inputKind || '')) {
      out.set(it.sourceName, it.inputKind);
    }
  }
  return out;
}

// scenes: the stream scenes that exist in OBS, in the order to report them.
async function check(obs, scenes) {
  let special = {};
  try { special = await obs.request('GetSpecialInputs'); } catch { /* none */ }
  const globals = new Set(Object.values(special || {}).filter(Boolean));
  const per = new Map();
  for (const s of scenes) per.set(s, await heardIn(obs, s));
  const kinds = new Map();
  for (const m of per.values()) for (const [k, v] of m) if (!globals.has(k)) kinds.set(k, v);
  const sources = [];
  for (const [name, kind] of kinds) {
    let muted = false;
    try { muted = !!(await obs.request('GetInputMute', { inputName: name })).inputMuted; } catch { /* leave it */ }
    const inScenes = scenes.filter((s) => per.get(s).has(name));
    sources.push({ name, kind, muted, inScenes, missing: scenes.filter((s) => !per.get(s).has(name)) });
  }
  sources.sort((a, b) => a.name.localeCompare(b.name));
  return { scenes, sources, at: Date.now() };
}

// Makes each scene hear a source: turns on its hidden item there if it has one, else adds an item of it.
// Returns the scenes changed.
async function addToScenes(obs, sourceName, scenes) {
  const added = [];
  for (const sceneName of scenes) {
    if ((await heardIn(obs, sceneName)).has(sourceName)) continue;
    let items = [];
    try { items = (await obs.request('GetSceneItemList', { sceneName })).sceneItems || []; } catch { /* add one */ }
    const hidden = items.find((i) => i.sourceName === sourceName);
    if (hidden) await obs.request('SetSceneItemEnabled', { sceneName, sceneItemId: hidden.sceneItemId, sceneItemEnabled: true });
    else await obs.request('CreateSceneItem', { sceneName, sourceName, sceneItemEnabled: true });
    added.push(sceneName);
  }
  return added;
}

module.exports = { AUDIO_ONLY, heardIn, check, addToScenes };
