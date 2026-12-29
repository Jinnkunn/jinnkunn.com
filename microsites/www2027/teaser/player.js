/* global document, window, location */
(() => {
  "use strict";

  const $ = (selector) => document.querySelector(selector);
  const page = $("main");
  const screen = $(".screen");
  const film = $("video");
  const cover = $(".cover");
  const controls = $(".controls");
  const toggle = $(".toggle");
  const seek = $(".seek");
  const mute = $(".mute");
  const expand = $(".expand");
  const collapse = $(".collapse");
  const elapsed = $("#elapsed");
  const captions = $(".captions");
  const track = film.querySelector("track");
  const scenes = [...document.querySelectorAll(".scene a")];
  const panels = [...document.querySelectorAll("nav [aria-controls]")];
  let currentScene;

  // Browsers can ignore "download" between local files. Keep the screening
  // open when the viewer opens the adjacent originals from a file: preview.
  if (location.protocol === "file:") {
    for (const link of document.querySelectorAll("[download]")) {
      link.removeAttribute("download");
      link.target = "_blank";
      link.rel = "noopener";
    }
    $(".download").classList.add("local");
    $(".download").setAttribute("aria-label", "Open MP4 in a new tab");
    $("#credits .files a").textContent = "Open credits & terms";
    $(".warning a").textContent = "Open the MP4";
  }

  function clock(time) {
    const seconds = Math.round(time);
    return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  }

  function label(button, text) {
    button.title = text;
    button.setAttribute("aria-label", text);
  }

  function updateTime() {
    const time = film.currentTime;
    seek.value = time;
    seek.style.setProperty("--position", (100 * time) / seek.max + "%");
    elapsed.textContent = clock(time);
    seek.setAttribute("aria-valuetext", clock(time) + " of " + clock(Number(seek.max)));
    const active = scenes.filter((link) => Number(link.dataset.start) <= time).pop();
    if (active !== currentScene) {
      currentScene?.removeAttribute("aria-current");
      currentScene = active;
      active?.setAttribute("aria-current", "time");
    }
  }

  function updateState() {
    const playing = !film.paused && !film.ended;
    controls.classList.toggle("playing", playing);
    label(toggle, playing ? "Pause" : atEnd() ? "Replay" : "Play");
  }

  // A paused seek to the final frame doesn't always dispatch an ended event.
  function atEnd() {
    return film.ended || film.currentTime >= film.duration - 0.05;
  }

  function fallback() {
    // Native controls remain usable if a browser cannot start inline playback.
    page.classList.remove("watching");
    film.controls = true;
    cover.hidden = true;
    controls.hidden = true;
    captions.hidden = true;
    $(".warning").hidden = !film.error;
  }

  async function play(start) {
    if (start !== undefined) film.currentTime = start;
    try {
      await film.play();
    } catch (error) {
      if (error.name !== "AbortError") fallback();
    }
  }

  function togglePlayback() {
    if (film.paused || film.ended) play(atEnd() ? 0 : undefined);
    else {
      film.pause();
      updateState();
    }
  }

  // At phone widths the embedded lettering would be about 7 px. The same
  // cues can instead fill that strip at reading size, without a second line.
  function showCaption() {
    captions.hidden = controls.hidden || film.controls || track.readyState !== 2;
    captions.textContent = track.track.activeCues?.[0]?.text || "";
  }
  track.addEventListener("load", showCaption);
  track.track.addEventListener("cuechange", showCaption);
  track.track.mode = "hidden";

  // Settle the layout before animating. No new measurements on pause or replay.
  function setWatching(watching) {
    const animate =
      screen.animate && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const items = animate ? [$(".event"), $("h1"), $(".authors"), screen] : [];
    const before = items.map((item) => item.getBoundingClientRect());
    const opacity = items.map((item) => window.getComputedStyle(item).opacity);
    page.classList.toggle("watching", watching);
    cover.hidden = watching;
    controls.hidden = !watching;
    showCaption();

    const after = items.map((item) => item.getBoundingClientRect());
    items.forEach((item, i) => {
      const dx = before[i].left - after[i].left;
      const dy = before[i].top - after[i].top;
      const scale = before[i].width / after[i].width;
      const targetOpacity = window.getComputedStyle(item).opacity;
      const fading = targetOpacity === "0";
      if (opacity[i] === targetOpacity && !dx && !dy && scale === 1) return;
      item.animate(
        [
          {
            opacity: opacity[i],
            transformOrigin: "top left",
            transform: `translate(${dx}px, ${dy}px) scale(${scale})`,
          },
          {
            opacity: targetOpacity,
            transformOrigin: "top left",
            transform: fading ? `translate(${dx}px, ${dy - 10}px)` : "none",
          },
        ],
        { duration: fading ? 155 : 390, easing: "cubic-bezier(.22,.65,.25,1)" },
      );
    });
    if (animate && before.at(-1).width !== after.at(-1).width) {
      $("nav").animate([{ opacity: 0 }, { opacity: 1 }], {
        delay: 160,
        duration: 220,
        fill: "backwards",
      });
    }
  }

  function collapsePlayer() {
    if (controls.hidden || document.fullscreenElement || film.webkitDisplayingFullscreen) return;
    film.pause();
    const ended = atEnd();
    const resume = !ended && film.currentTime > 0;
    const action = ended ? "Replay teaser" : resume ? "Resume" : "Play teaser";
    const time = clock(resume ? film.currentTime : Number(seek.max));
    $(".cta .action").textContent = action;
    $(".cta .length").textContent = time;
    cover.setAttribute("aria-label", resume ? "Resume teaser at " + time : action + ", " + time);
    setWatching(false);
    cover.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  film.addEventListener("error", fallback);
  film.addEventListener("play", () => {
    updateState();
    if (!controls.hidden || film.controls || film.paused) return;
    const keyboard = cover.matches(":focus-visible");
    setWatching(true);
    if (keyboard) toggle.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  });
  film.addEventListener("pause", updateState);
  film.addEventListener("ended", updateState);
  film.addEventListener("seeked", updateState);
  film.addEventListener("timeupdate", updateTime);
  film.addEventListener("loadedmetadata", () => {
    seek.max = film.duration;
  });
  cover.addEventListener("click", () => play(atEnd() ? 0 : undefined));
  collapse.addEventListener("click", collapsePlayer);
  film.addEventListener("click", () => {
    if (!film.controls) togglePlayback();
  });
  toggle.addEventListener("click", togglePlayback);
  seek.addEventListener("input", () => {
    // The last seek step can be a fraction of a second before the final frame.
    const requested = seek.valueAsNumber;
    const lastStep = requested + Number(seek.step) > Number(seek.max) + 1e-6;
    film.currentTime = lastStep ? film.duration : requested;
    updateTime();
  });
  mute.addEventListener("click", () => {
    film.muted = !film.muted;
  });
  film.addEventListener("volumechange", () => {
    controls.classList.toggle("muted", film.muted);
    label(mute, film.muted ? "Unmute" : "Mute");
  });

  // Full-screen the composed player where possible. iPhones can use native video.
  const canExpand = document.fullscreenEnabled && screen.requestFullscreen;
  expand.hidden = !(canExpand || film.webkitEnterFullscreen);
  expand.addEventListener("click", async () => {
    try {
      if (document.fullscreenElement === screen) await document.exitFullscreen();
      else if (canExpand) await screen.requestFullscreen();
      else film.webkitEnterFullscreen();
    } catch {
      expand.hidden = true;
    }
  });
  document.addEventListener("fullscreenchange", () => {
    const full = document.fullscreenElement === screen;
    screen.classList.toggle("fullscreen", full);
    label(expand, full ? "Exit full screen" : "Full screen");
  });

  // Space and the arrow keys work after a mouse click as well as from the keyboard.
  document.addEventListener("keydown", (event) => {
    if (
      controls.hidden ||
      film.controls ||
      event.metaKey ||
      event.altKey ||
      event.ctrlKey ||
      (event.target !== document.body && !screen.contains(event.target))
    )
      return;
    if (event.key === "Escape") {
      collapsePlayer();
    } else if (event.key === " " && !event.target.closest("button, input")) {
      event.preventDefault();
      togglePlayback();
    } else if (event.target !== seek && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
      event.preventDefault();
      film.currentTime = Math.max(0, film.currentTime + (event.key === "ArrowLeft" ? -5 : 5));
    }
  });

  function closePanel(link) {
    link.setAttribute("aria-expanded", "false");
    document.getElementById(link.getAttribute("aria-controls")).hidden = true;
  }

  for (const link of panels) {
    const panel = document.getElementById(link.getAttribute("aria-controls"));
    closePanel(link);
    link.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (!panel.hidden) return closePanel(link);
      for (const other of panels) {
        document.getElementById(other.getAttribute("aria-controls")).hidden = other !== link;
        other.setAttribute("aria-expanded", String(other === link));
      }
      // Locate the current passage once. Later cue changes must never scroll
      // the text away while someone is reading another part of the transcript.
      updateTime();
      const jump = panel.id === "transcript" && currentScene && currentScene !== scenes[0];
      const target = jump ? currentScene : panel.querySelector("h2");
      target.focus({ preventScroll: true });
      (jump ? target : panel).scrollIntoView({ block: "start" });
    });
    panel.querySelector(".close").addEventListener("click", () => {
      closePanel(link);
      link.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    });
  }

  for (const scene of scenes) {
    scene.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      closePanel($("#read"));
      play(Number(scene.dataset.start));
      window.scrollTo(0, 0);
      if (controls.hidden) cover.focus({ preventScroll: true });
      else toggle.focus({ preventScroll: true });
    });
  }

  if (film.error) fallback();
  else {
    film.controls = false;
    cover.hidden = false;
    updateTime();
  }
})();
