"use strict";
window.renderNotice = () => {
  const [count, review, german] = window.clipboardNotice;
  document.documentElement.lang = german ? "de" : "en";
  const destination = review
    ? (german ? "Linksammler" : "Link collector")
    : (german ? "Downloadliste" : "Downloads");
  document.querySelector("b").textContent = "GRABONAUT · " + destination;
  document.querySelector("strong").textContent = german
    ? (count === 1 ? "1 neuer Link erfasst" : count + " neue Links erfasst")
    : (count === 1 ? "1 new link captured" : count + " new links captured");
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const bar = document.querySelector("i");
    bar.getAnimations().forEach(animation => animation.cancel());
    bar.animate([{transform: "scaleX(1)"}, {transform: "scaleX(0)"}], {duration: 4000, fill: "forwards"});
  }
};
if (window.clipboardNotice) window.renderNotice();
