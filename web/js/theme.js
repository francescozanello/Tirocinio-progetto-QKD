// Gestione del tema chiaro/scuro.
//
// Comportamento:
//  - All'apertura la pagina usa il tema del sistema operativo (nessun attributo su <html>,
//    decide la media query prefers-color-scheme nel CSS).
//  - Il pulsante alterna chiaro <-> scuro. La scelta viene scritta come <html data-theme="...">
//    (che nel CSS prevale sul sistema) e salvata nel browser (localStorage).
//  - Finché l'utente non ha mai cliccato, se cambia il tema del sistema la pagina lo segue.

(function () {
  "use strict";

  var STORAGE_KEY = "qkd-theme";
  var root = document.documentElement; // l'elemento <html>
  var systemDark = window.matchMedia("(prefers-color-scheme: dark)");

  // localStorage può non essere disponibile (navigazione privata, dati bloccati):
  // ogni accesso sta in try/catch e, in caso di errore, si resta sul tema del sistema.
  function readSaved() {
    try {
      var value = localStorage.getItem(STORAGE_KEY);
      return value === "light" || value === "dark" ? value : null;
    } catch (e) {
      return null;
    }
  }

  function save(theme) {
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch (e) {
      /* non è grave: la scelta vale solo per questa visita */
    }
  }

  // Il tema realmente in uso: quello scelto a mano, altrimenti quello del sistema.
  function currentTheme() {
    return root.getAttribute("data-theme") || (systemDark.matches ? "dark" : "light");
  }

  // 1. Subito, prima del disegno della pagina: se c'è una scelta salvata la applica,
  //    così chi ha scelto "scuro" non vede un lampo di bianco a ogni apertura.
  var saved = readSaved();
  if (saved) {
    root.setAttribute("data-theme", saved);
  }

  // 2. Quando l'HTML è pronto, collega il pulsante.
  document.addEventListener("DOMContentLoaded", function () {
    var button = document.getElementById("theme-toggle");
    if (!button) {
      return;
    }
    // Allinea l'interruttore al tema in uso: aria-checked="true" = scuro. Basta questo:
    // il CSS sposta il pallino, colora il binario e sceglie l'icona (sole o luna).
    function refresh() {
      button.setAttribute("aria-checked", String(currentTheme() === "dark"));
    }

    // Durante il cambio di tema spegniamo per un istante le transizioni: i pulsanti ne hanno una
    // (per l'effetto al passaggio del mouse) e cambierebbero colore sfumando, in ritardo rispetto
    // al resto della pagina. "change" è la funzione che applica il nuovo tema.
    function withoutTransitions(change) {
      root.classList.add("theme-switching");
      change();
      // Leggere una dimensione obbliga il browser a ricalcolare SUBITO gli stili, mentre le
      // transizioni sono ancora spente; dopo si può togliere la classe.
      void document.body.offsetHeight;
      root.classList.remove("theme-switching");
    }

    var reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

    // Passaggio morbido: il browser "fotografa" la pagina, applica il nuovo tema e fa
    // sfumare la vecchia immagine nella nuova (View Transitions API). Tutto sfuma insieme.
    // Se il browser non la supporta, o l'utente ha chiesto meno animazioni, il cambio è immediato.
    function changeTheme(change) {
      if (!document.startViewTransition || reducedMotion.matches) {
        withoutTransitions(change);
        return;
      }
      document.startViewTransition(function () {
        withoutTransitions(change);
      });
    }

    button.addEventListener("click", function () {
      var next = currentTheme() === "dark" ? "light" : "dark";
      changeTheme(function () {
        root.setAttribute("data-theme", next);
        refresh();
      });
      save(next);
    });

    // Se l'utente non ha ancora scelto, segue i cambi del sistema (es. tramonto automatico).
    systemDark.addEventListener("change", function () {
      if (!readSaved()) {
        changeTheme(refresh);
      }
    });

    refresh();

    // Solo dopo il primo disegno abilitiamo l'animazione (vedi il CSS di .is-ready):
    // lo stato iniziale deve comparire subito, senza far scorrere il pallino.
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        button.classList.add("is-ready");
      });
    });
  });
})();
