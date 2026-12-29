// Logica dell'interfaccia.
//
// Questo file mostra le schermate e reagisce ai clic, ma non invia niente e non calcola costi:
// per tutto questo chiede al "backend", l'oggetto window.QkdBackend. Per ora lo fornisce la
// simulazione in js/mock.js; quando arriverà il backend vero, lo fornirà un altro file con le
// stesse funzioni e gli stessi eventi (elenco in cima a mock.js), e questo file resterà com'è.
//
// Indice:
//   1. Utilità
//   2. Schede (Chat / Cartella condivisa)
//   3. Cartella condivisa: riepilogo, selezione e righe
//   4. Dialog: aggiunta file (scelta del livello)
//   5. Dialog: eliminazione file
//   6. Configurazione e ingresso nell'app
//   7. Chat (messaggi, file, pad L1)
//   8. Cartella: livello dei file, sincronizzazione, percorso
//   9. Eventi dal backend (connessione, messaggi ricevuti, azioni del peer)

(function () {
  "use strict";

  // Il file ha "defer" nell'HTML: viene eseguito quando la pagina è già stata letta
  // per intero, quindi tutti gli elementi esistono e non serve DOMContentLoaded.

  var backend = window.QkdBackend;

  // ==========================================================================
  // 1. UTILITÀ
  // ==========================================================================

  // Abbreviazione: scrive $("id") invece di document.getElementById("id")
  function $(id) {
    return document.getElementById(id);
  }

  // Nomi dei tre livelli di protezione
  var LEVEL_LABELS = {
    1: "L1 OTP",
    2: "L2 Ratchet",
    3: "L3 PQ ibrido"
  };

  // Icona di ogni livello (simboli dello sprite nell'HTML): lucchetto nel quadrato, lucchetto, scudo.
  var LEVEL_ICONS = {
    1: "lock-square",
    2: "lock",
    3: "shield"
  };

  // Costruisce un'icona: <svg class="icon"><use href="#i-nome"/></svg>.
  // Gli elementi SVG si creano con createElementNS e lo spazio dei nomi SVG: con createElement
  // normale il browser li tratterebbe come elementi HTML sconosciuti e non li disegnerebbe.
  var SVG_NS = "http://www.w3.org/2000/svg";

  function createIcon(name, extraClass) {
    var svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "icon" + (extraClass ? " " + extraClass : ""));
    svg.setAttribute("aria-hidden", "true"); // decorativa: il testo accanto dice già tutto
    var use = document.createElementNS(SVG_NS, "use");
    use.setAttribute("href", "#i-" + name);
    svg.appendChild(use);
    return svg;
  }

  // Riempie un badge: colore del livello, icona e nome.
  function setBadge(badge, level) {
    badge.className = "badge badge--l" + level;
    badge.textContent = ""; // svuota il contenuto precedente
    badge.append(createIcon(LEVEL_ICONS[level], "icon--sm"), document.createTextNode(LEVEL_LABELS[level]));
  }

  // Da byte a testo leggibile ("97 B", "48,0 KB", "187,6 MB"), con la virgola decimale italiana.
  function formatSize(bytes) {
    var units = ["B", "KB", "MB", "GB", "TB"];
    var value = bytes;
    var i = 0;
    while (value >= 1024 && i < units.length - 1) {
      value = value / 1024;
      i++;
    }
    if (i === 0) {
      return Math.round(value) + " B";
    }
    return value.toLocaleString("it-IT", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + " " + units[i];
  }

  // Byte di pad in KiB, con un decimale: "24,1 KiB"
  function formatKiB(bytes) {
    return (bytes / 1024).toLocaleString("it-IT", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + " KiB";
  }

  // Durata stimata: "circa 1 s", "circa 20 s", "circa 2 min"
  function formatSeconds(seconds) {
    if (seconds < 90) {
      return "circa " + Math.max(1, Math.round(seconds)) + " s";
    }
    return "circa " + Math.round(seconds / 60) + " min";
  }

  // Aggiunge lo zero iniziale ai numeri a una cifra: 5 -> "05"
  function pad2(n) {
    return n < 10 ? "0" + n : String(n);
  }

  // "30/10/2026 23:40"
  function formatDateTime(date) {
    return pad2(date.getDate()) + "/" + pad2(date.getMonth() + 1) + "/" + date.getFullYear() +
      " " + pad2(date.getHours()) + ":" + pad2(date.getMinutes());
  }

  // "23:45:00"
  function formatTime(date) {
    return pad2(date.getHours()) + ":" + pad2(date.getMinutes()) + ":" + pad2(date.getSeconds());
  }

  // Lunghezza in byte del testo (UTF-8): una lettera accentata o un'emoji pesano più di 1 byte,
  // quindi text.length non basterebbe.
  function utf8Length(text) {
    return new TextEncoder().encode(text).length;
  }

  // Il nome del peer, come scritto nella configurazione
  function peerName() {
    return $("peer-name").textContent;
  }

  // La tessera chiara che scorre dietro la scelta attiva: la usano le schede, i tre livelli della chat e la modalità.
  // bar: la barra che contiene le scelte; activeSelector: il selettore CSS della scelta attiva.
  // Restituisce la funzione da chiamare quando la scelta cambia.
  function createThumb(bar, activeSelector) {
    // Misura la scelta attiva e passa posizione e larghezza al CSS con due variabili.
    function place() {
      var active = bar.querySelector(activeSelector);
      bar.style.setProperty("--thumb-x", active.offsetLeft + "px");
      bar.style.setProperty("--thumb-w", active.offsetWidth + "px");
    }

    // Se una scelta cambia larghezza (finestra ridimensionata, numero di file più lungo) la tessera si adegua.
    var sizes = new ResizeObserver(place);
    Array.prototype.forEach.call(bar.children, function (item) {
      sizes.observe(item);
    });

    // Finito lo scorrimento si toglie la classe: i prossimi adattamenti saranno immediati.
    bar.addEventListener("transitionend", function (event) {
      if (event.pseudoElement === "::before" && event.target === bar) {
        bar.classList.remove("is-sliding");
      }
    });

    return function slide() {
      bar.classList.add("is-sliding"); // con questa classe il CSS fa scorrere la tessera
      place();
    };
  }

  // ==========================================================================
  // 2. SCHEDE
  // Pattern WAI-ARIA "tabs": clic, frecce sinistra/destra, Home e Fine.
  // ==========================================================================

  var tabs = Array.prototype.slice.call(document.querySelectorAll('[role="tab"]'));

  var slideTabThumb = createThumb(document.querySelector(".tabs"), '[aria-selected="true"]');

  function selectTab(tab, moveFocus) {
    // false se la scheda era già quella attiva: allora la tessera non si muove
    var changing = tab.getAttribute("aria-selected") !== "true";
    tabs.forEach(function (t) {
      var selected = t === tab;
      t.setAttribute("aria-selected", String(selected)); // l'attributo comanda anche lo stile (CSS)
      t.tabIndex = selected ? 0 : -1;                    // solo la scheda attiva è raggiungibile con Tab
      $(t.getAttribute("aria-controls")).hidden = !selected; // mostra solo il pannello collegato
    });
    if (changing) {
      slideTabThumb();
    }
    if (moveFocus) {
      tab.focus();
    }
  }

  tabs.forEach(function (tab, index) {
    tab.addEventListener("click", function () {
      selectTab(tab, false);
    });

    tab.addEventListener("keydown", function (event) {
      var next = null;
      if (event.key === "ArrowRight") {
        next = tabs[(index + 1) % tabs.length];            // dopo l'ultima si torna alla prima
      } else if (event.key === "ArrowLeft") {
        next = tabs[(index - 1 + tabs.length) % tabs.length];
      } else if (event.key === "Home") {
        next = tabs[0];
      } else if (event.key === "End") {
        next = tabs[tabs.length - 1];
      }
      if (next) {
        event.preventDefault(); // evita lo scorrimento della pagina con le frecce
        selectTab(next, true);
      }
    });
  });

  // ==========================================================================
  // 3. CARTELLA CONDIVISA: riepilogo, selezione, righe
  // ==========================================================================

  var tbody = $("file-table-body");
  var deleteButton = $("delete-file-btn");
  var changeLevelButton = $("change-level-btn");
  var selectedRow = null; // la riga selezionata, o null
  var connected = false;  // diventa true quando il backend annuncia la connessione al peer

  // Messaggio breve accanto ai pulsanti (zona con aria-live: viene letto dai lettori di schermo).
  // state: "success" (verde, predefinito), "pending" (grigio) o "error" (rosso).
  function setFolderStatus(text, state) {
    var el = $("folder-status");
    $("folder-status-text").textContent = text; // il pallino colorato davanti al testo resta
    el.classList.remove("status--success", "status--error", "status--pending");
    el.classList.add("status--" + (state || "success"));
  }

  // Un evento della cartella: lo mostra accanto ai pulsanti E lo scrive nella chat come avviso
  // (come faceva l'app originale con "[Shared folder] ...").
  function logFolder(text, state) {
    setFolderStatus(text, state);
    addSystemMessage(text, state === "error");
  }

  // Stato di sincronizzazione di una riga, con testo e icona:
  // "ok" (sincronizzato), "pending" (in attesa), "sending" (invio in corso), "failed" (non inviato).
  // Per "failed" il testo è il motivo dato dal backend (pad finito, ticket scaduto, connessione persa...).
  var SYNC_STATES = {
    ok:      { text: "Sincronizzato", icon: "circle-check" },
    pending: { text: "In attesa",     icon: "circle" },
    sending: { text: "Invio…",        icon: "loader" },
    failed:  { text: "Non inviato",   icon: "alert-triangle" }
  };

  function setRowState(row, state, reason) {
    row.dataset.state = state;
    var el = row.querySelector(".sync-state");
    el.className = "sync-state sync-state--" + state; // il CSS dà il colore (e fa girare l'icona dell'invio)
    el.textContent = "";
    el.append(createIcon(SYNC_STATES[state].icon, "icon--sm"),
      document.createTextNode(state === "failed" && reason ? reason : SYNC_STATES[state].text));
  }

  // Livello di una riga: badge e, sotto, chi lo ha impostato. È la base della regola del paper
  // (sezione 3.3): abbassare il livello può farlo solo chi lo ha impostato.
  function setRowLevel(row, level, setBy) {
    row.dataset.level = String(level);
    row.dataset.setby = setBy;
    setBadge(row.querySelector(".badge"), level);
    row.querySelector(".level-by").textContent = setBy === "me" ? "scelto da te" : "scelto da " + peerName();
  }

  // Icona del tipo di file, scelta dall'estensione (ultima parte del nome, dopo l'ultimo punto).
  var FILE_ICON_GROUPS = [
    { icon: "file-table", ext: ["xls", "xlsx", "csv", "ods"] },
    { icon: "file-image", ext: ["png", "jpg", "jpeg", "gif", "svg", "webp", "bmp"] },
    { icon: "file-zip", ext: ["zip", "rar", "7z", "gz", "tar"] },
    { icon: "file-code", ext: ["json", "js", "py", "html", "css", "xml", "sh", "exe", "msi", "bin"] }
  ];

  function fileIconName(name) {
    var dot = name.lastIndexOf(".");
    var ext = dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
    var group = FILE_ICON_GROUPS.find(function (g) {
      return g.ext.indexOf(ext) !== -1;
    });
    return group ? group.icon : "file-text"; // testo, PDF e tutto il resto
  }

  // Ricalcola numero di file e dimensione totale leggendo data-size di ogni riga.
  // La "verità" sta nella tabella: così non rischiamo di tenere numeri che non tornano.
  function updateSummary() {
    var rows = tbody.querySelectorAll("tr");
    var total = 0;
    rows.forEach(function (row) {
      total += Number(row.dataset.size) || 0;
    });
    var now = new Date();

    $("folder-count").textContent = rows.length + " file";
    $("folder-total").textContent = formatSize(total);
    $("folder-checked").textContent = formatTime(now);
    $("folder-checked").dateTime = now.toISOString();

    // Il numero di file compare anche nella scheda "Cartella condivisa"
    $("file-count").textContent = String(rows.length);
  }

  // "Elimina file" e "Cambia livello" servono solo con una riga selezionata e a connessione stabilita.
  function updateRowActions() {
    var enabled = connected && selectedRow !== null;
    deleteButton.disabled = !enabled;
    changeLevelButton.disabled = !enabled;
  }

  // Seleziona una riga (o nessuna, passando null).
  function selectRow(row) {
    if (selectedRow) {
      selectedRow.classList.remove("is-selected");
    }
    selectedRow = row;
    if (row) {
      row.classList.add("is-selected");
    }
    updateRowActions();
  }

  // Delegazione degli eventi: un solo ascoltatore sul <tbody> invece di uno per riga.
  // Così funziona anche per le righe aggiunte dopo, senza ricollegare nulla.
  tbody.addEventListener("click", function (event) {
    var row = event.target.closest("tr");
    if (row) {
      selectRow(row);
    }
  });

  tbody.addEventListener("keydown", function (event) {
    if (event.key === "Enter" || event.key === " ") {
      var row = event.target.closest("tr");
      if (row) {
        event.preventDefault(); // lo spazio altrimenti farebbe scorrere la pagina
        selectRow(row);
      }
    }
  });

  // La riga di un file, cercata per percorso (o null)
  function findRow(path) {
    return Array.prototype.find.call(tbody.querySelectorAll("tr"), function (row) {
      return row.dataset.path === path;
    }) || null;
  }

  // Costruisce una riga con createElement e textContent: il testo (es. un nome di file)
  // viene inserito come TESTO, mai interpretato come HTML. Con innerHTML un file chiamato
  // "<img onerror=...>" potrebbe eseguire codice (attacco XSS).
  // file: { path, size, level, setBy ("me" o "peer"), state, reason, mtime (data) }
  function createFileRow(file) {
    var tr = document.createElement("tr");
    tr.dataset.path = file.path;
    tr.dataset.size = String(file.size);
    tr.tabIndex = 0;

    var th = document.createElement("th");
    th.scope = "row";
    var fileName = document.createElement("span");
    fileName.className = "file-name";
    var nameText = document.createElement("span");
    nameText.textContent = file.path; // sempre come testo, mai come HTML
    fileName.append(createIcon(fileIconName(file.path), "file-icon"), nameText);
    th.appendChild(fileName);

    var tdLevel = document.createElement("td");
    var badge = document.createElement("span");
    badge.className = "badge"; // setRowLevel lo cerca con questa classe
    var levelBy = document.createElement("span");
    levelBy.className = "level-by";
    tdLevel.append(badge, levelBy);

    var tdSize = document.createElement("td");
    tdSize.textContent = formatSize(file.size);

    var tdDate = document.createElement("td");
    var time = document.createElement("time");
    time.dateTime = file.mtime.toISOString();
    time.textContent = formatDateTime(file.mtime);
    tdDate.appendChild(time);

    var tdState = document.createElement("td");
    var stateLabel = document.createElement("span");
    stateLabel.className = "sync-state"; // setRowState cerca questo elemento, poi ne imposta testo e colore
    tdState.appendChild(stateLabel);

    tr.append(th, tdLevel, tdSize, tdDate, tdState);
    setRowLevel(tr, file.level, file.setBy);
    setRowState(tr, file.state || "ok", file.reason);
    return tr;
  }

  // Aggiunge una riga, o sostituisce quella di un file con lo stesso nome.
  function putRow(row) {
    var existing = findRow(row.dataset.path);
    if (existing) {
      if (existing === selectedRow) {
        selectRow(null);
      }
      existing.replaceWith(row);
    } else {
      tbody.appendChild(row);
    }
  }

  // Invia il file di una riga. Restituisce una Promise che si risolve con true se l'invio
  // riesce, false se fallisce (la riga mostra il motivo).
  function sendRow(row) {
    setRowState(row, "sending");
    var level = Number(row.dataset.level);
    return backend.sendFile(row.dataset.path, Number(row.dataset.size), level).then(function () {
      // Nel frattempo la riga può essere stata eliminata, o il file cambiato di livello
      if (row.isConnected && row.dataset.state === "sending" && Number(row.dataset.level) === level) {
        setRowState(row, "ok");
      }
      return true;
    }, function (error) {
      if (row.isConnected && row.dataset.state === "sending") {
        setRowState(row, "failed", error.text);
      }
      return false;
    });
  }

  // Riepilogo di un gruppo di invii falliti: con un solo motivo lo scrive, con più motivi
  // rimanda alla colonna Stato.
  function failureSummary(rows) {
    var reasons = [];
    rows.forEach(function (row) {
      var reason = row.querySelector(".sync-state").textContent;
      if (reasons.indexOf(reason) === -1) {
        reasons.push(reason);
      }
    });
    var count = rows.length + (rows.length === 1 ? " file non inviato" : " file non inviati");
    return count + (reasons.length === 1 ? ": " + reasons[0] : ": il motivo è nella colonna Stato");
  }

  // Aggiunge (o sostituisce, se esiste già un file con lo stesso nome) i file scelti.
  function addFiles(files, level) {
    // Con la sincronizzazione automatica i file partono subito ("Invio…"); con quella
    // disattivata restano "in attesa" fino a "Sincronizza ora".
    var autoSync = $("auto-sync").checked;
    var added = files.map(function (file) {
      var row = createFileRow({
        path: file.name, size: file.size, level: level, setBy: "me",
        state: "pending", mtime: new Date(file.lastModified)
      });
      putRow(row);
      return row;
    });
    updateSummary();
    logFolder(files.length + (files.length === 1 ? " file aggiunto" : " file aggiunti") +
      " (" + LEVEL_LABELS[level] + ")" + (autoSync ? "" : ": in attesa di sincronizzazione"));

    if (autoSync) {
      Promise.all(added.map(sendRow)).then(function () {
        var failed = added.filter(function (row) {
          return row.isConnected && row.dataset.state === "failed";
        });
        if (failed.length > 0) {
          logFolder(failureSummary(failed), "error");
        }
      });
    }
  }

  // ==========================================================================
  // 4. DIALOG: AGGIUNTA FILE (scelta del livello)
  // Flusso: "Aggiungi file…" -> selettore del sistema -> dialog del livello -> righe nella tabella.
  // ==========================================================================

  var fileInput = $("folder-file-input");
  var levelDialog = $("level-dialog");
  var levelForm = $("level-form");
  var levelRadios = Array.prototype.slice.call(levelForm.elements.dialog_level);
  var pendingFiles = []; // i file scelti, in attesa della scelta del livello
  var levelMode = "add"; // lo stesso dialog serve a due scopi: "add" (nuovi file) e "change" (file esistente)
  var levelRow = null;   // in modalità "change": la riga di cui si sta cambiando il livello

  // Apre il dialog del livello per l'uno o per l'altro scopo.
  function openLevelDialog(mode, targetText, preselectedLevel) {
    levelMode = mode;
    $("level-dialog-title").textContent =
      mode === "change" ? "Cambia il livello di protezione" : "Livello di protezione QKD";
    $("level-dialog-target").textContent = targetText;

    // Regola del paper (sezione 3.3): se il livello attuale l'ha scelto il peer, si può solo alzare.
    // I livelli più bassi (numero più alto) restano visibili ma non si possono scegliere.
    var peerChose = mode === "change" && levelRow.dataset.setby !== "me";
    levelRadios.forEach(function (radio) {
      radio.disabled = peerChose && Number(radio.value) > preselectedLevel;
      radio.checked = Number(radio.value) === preselectedLevel;
    });

    levelForm.elements.remember.checked = false;
    // "Ricorda la scelta" riguarda solo i file nuovi: nel cambio di livello non ha senso.
    levelForm.elements.remember.closest("label").hidden = mode === "change";
    // La regola vale solo nel cambio di livello: lì il testo dice anche chi ha scelto quello attuale.
    var rule = $("level-dialog-rule");
    rule.hidden = mode !== "change";
    if (mode === "change") {
      rule.textContent = peerChose
        ? "Il livello attuale l'ha scelto " + peerName() + ": puoi solo alzarlo (verso L1)."
        : "Il livello attuale l'hai scelto tu: puoi alzarlo o abbassarlo. Abbassarlo può farlo solo chi lo ha scelto.";
    }
    updateDialogCost();
    levelDialog.returnValue = ""; // vedi la nota nel dialog di eliminazione
    levelDialog.showModal();
  }

  // Costo stimato dei file nuovi a L1, mostrato sotto le opzioni quando L1 è spuntato.
  function updateDialogCost() {
    var cost = $("level-dialog-cost");
    var level = Number(levelForm.elements.dialog_level.value);
    cost.hidden = levelMode !== "add" || level !== 1;
    if (cost.hidden) {
      return;
    }
    var total = { padSend: 0, seconds: 0 };
    pendingFiles.forEach(function (file) {
      var estimate = backend.estimate("file", file.size, 1);
      total.padSend += estimate.padSend;
      total.seconds += estimate.seconds;
    });
    cost.textContent = total.padSend > padRemaining
      ? "A L1 servirebbero circa " + formatKiB(total.padSend) + " di pad, ne restano " +
        formatKiB(padRemaining) + ": il file risulterebbe non inviato."
      : "A L1: circa " + formatKiB(total.padSend) + " di pad (ne restano " + formatKiB(padRemaining) +
        ") e " + formatSeconds(total.seconds) + " di invio.";
  }

  levelForm.addEventListener("change", updateDialogCost);

  $("add-files-btn").addEventListener("click", function () {
    fileInput.click(); // apre il selettore di file nascosto
  });

  // Punto d'ingresso unico per i file nuovi, sia dal selettore sia dal trascinamento.
  function handleNewFiles(files) {
    if (files.length === 0) {
      return;
    }

    var defaultLevel = Number($("default-level").value);

    // Se l'utente ha disattivato "Chiedi il livello", si usa direttamente quello predefinito.
    if (!$("ask-on-add").checked) {
      addFiles(files, defaultLevel);
      return;
    }

    pendingFiles = files;
    openLevelDialog("add", files.length === 1 ? files[0].name : files.length + " file", defaultLevel);
  }

  fileInput.addEventListener("change", function () {
    // Array.from copia l'elenco: poi svuotiamo l'input, che altrimenti non emetterebbe
    // "change" se l'utente riscegliesse lo stesso file.
    var files = Array.from(fileInput.files);
    fileInput.value = "";
    handleNewFiles(files);
  });

  // --- Trascinamento dei file sulla zona tratteggiata ---

  var dropZone = $("drop-zone");

  // Durante un trascinamento non si possono leggere i file, ma si può sapere se si sta
  // trascinando un file: tra i "tipi" dell'operazione c'è la stringa "Files".
  function dragHasFiles(event) {
    return Boolean(event.dataTransfer) && Array.prototype.indexOf.call(event.dataTransfer.types, "Files") !== -1;
  }

  // Il clic sulla zona (o Invio/Spazio, perché è un pulsante) apre il selettore, come "Aggiungi file"
  dropZone.addEventListener("click", function () {
    fileInput.click();
  });

  ["dragenter", "dragover"].forEach(function (type) {
    dropZone.addEventListener(type, function (event) {
      if (dragHasFiles(event)) {
        event.preventDefault(); // senza questo il browser non permette di "lasciare" il file qui
        if (connected) {
          dropZone.classList.add("is-over");
        }
      }
    });
  });

  dropZone.addEventListener("dragleave", function () {
    dropZone.classList.remove("is-over");
  });

  dropZone.addEventListener("drop", function (event) {
    event.preventDefault(); // altrimenti il browser aprirebbe il file al posto dell'app
    dropZone.classList.remove("is-over");
    if (connected) {
      handleNewFiles(Array.from(event.dataTransfer.files));
    }
  });

  // Un file lasciato FUORI dalla zona farebbe aprire il file al browser, abbandonando l'app: lo evitiamo.
  window.addEventListener("dragover", function (event) {
    if (dragHasFiles(event)) {
      event.preventDefault();
    }
  });
  window.addEventListener("drop", function (event) {
    if (dragHasFiles(event)) {
      event.preventDefault();
    }
  });

  // L'evento "close" scatta quando il dialog si chiude, in qualunque modo (pulsante, Esc).
  levelDialog.addEventListener("close", function () {
    if (levelDialog.returnValue === "ok") {
      // .value su un gruppo di radio restituisce il valore di quello spuntato
      var level = Number(levelForm.elements.dialog_level.value);
      if (levelMode === "change") {
        if (levelRow && levelRow.isConnected) { // la riga potrebbe essere sparita nel frattempo
          applyLevelChange(levelRow, level);
        }
      } else {
        if (levelForm.elements.remember.checked) {
          $("default-level").value = String(level);
          $("ask-on-add").checked = false;
        }
        addFiles(pendingFiles, level);
      }
    }
    pendingFiles = [];
    levelRow = null;
  });

  // ==========================================================================
  // 5. DIALOG: ELIMINAZIONE FILE
  // ==========================================================================

  var deleteDialog = $("delete-dialog");

  deleteButton.addEventListener("click", function () {
    if (!selectedRow) {
      return;
    }
    $("delete-dialog-file").textContent = selectedRow.dataset.path;
    // returnValue NON si azzera da solo: se il dialog si chiude con Esc mantiene il valore
    // dell'apertura precedente (es. "delete") e il file verrebbe eliminato senza conferma.
    // Per questo lo azzeriamo ad ogni apertura.
    deleteDialog.returnValue = "";
    deleteDialog.showModal();
  });

  deleteDialog.addEventListener("close", function () {
    if (deleteDialog.returnValue === "delete" && selectedRow) {
      var row = selectedRow;
      var name = row.dataset.path;
      // L'eliminazione viaggia al livello del file eliminato (paper, sezione 3.3)
      var level = Number(row.dataset.level);
      row.remove();
      selectRow(null);
      updateSummary();
      backend.deleteFile(name, level).then(function () {
        logFolder("Eliminato: " + name);
      }, function (error) {
        logFolder("Eliminato qui, ma non dal peer (" + name + "): " + error.text, "error");
      });
    }
  });

  // ==========================================================================
  // 6. CONFIGURAZIONE E INGRESSO NELL'APP
  // Ruolo host/client, validazione in italiano, iscrizione e passaggio dalla schermata
  // di configurazione all'applicazione.
  // ==========================================================================

  var setupForm = $("setup-form");
  var peerIpInput = $("peer-ip");
  var enrollStatus = $("enroll-status");
  var startButton = $("start-btn");
  var enrolled = false; // diventa true dopo una registrazione riuscita

  // "host" o "client". .value su un gruppo di radio restituisce quello spuntato.
  function getRole() {
    return setupForm.elements.role.value;
  }

  // --- Messaggi d'errore sotto i campi ---
  // Convenzione dell'HTML: l'errore del campo con id "x" sta nell'elemento con id "x-error".

  function showError(input, message) {
    var error = $(input.id + "-error");
    error.textContent = message;
    error.hidden = false;
    input.setAttribute("aria-invalid", "true"); // bordo rosso (CSS) e "non valido" per i lettori di schermo
  }

  function clearError(input) {
    var error = $(input.id + "-error");
    error.textContent = "";
    error.hidden = true;
    input.removeAttribute("aria-invalid");
  }

  // --- Ruolo: l'indirizzo IP serve solo a chi si collega (client) ---

  function updateRole() {
    var isClient = getRole() === "client";
    peerIpInput.disabled = !isClient;
    peerIpInput.required = isClient;
    $("peer-ip-field").hidden = !isClient; // il campo si vede solo a chi si collega
    if (!isClient) {
      clearError(peerIpInput);
    }
  }

  var slideRoleThumb = createThumb(setupForm.querySelector(".seg"), ".seg__item:has(input:checked)");

  setupForm.addEventListener("change", function (event) {
    if (event.target.name === "role") {
      slideRoleThumb();
      updateRole();
      if (getRole() === "client") {
        peerIpInput.focus(); // l'utente deve scrivere subito l'indirizzo
      }
    }
  });

  // --- Validazione ---

  // Indirizzo IPv4 (es. 192.168.1.20) oppure nome di host (es. pc-alice.local, localhost).
  function isValidAddress(value) {
    if (/^\d+(\.\d+){3}$/.test(value)) {
      return value.split(".").every(function (part) {
        return Number(part) <= 255;
      });
    }
    return /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*$/.test(value);
  }

  // Ogni controllo restituisce il messaggio d'errore, oppure "" se il campo è valido.
  var checks = [
    {
      input: peerIpInput,
      message: function (value) {
        if (getRole() !== "client") {
          return "";
        }
        if (value === "") {
          return "Inserisci l'indirizzo IP del peer a cui collegarti.";
        }
        return isValidAddress(value) ? "" : "Indirizzo non valido. Esempio: 192.168.1.20";
      }
    },
    {
      input: $("my-user"),
      message: function (value) {
        return value === "" ? "Inserisci il tuo ID utente." : "";
      }
    },
    {
      input: $("peer-user"),
      message: function (value) {
        if (value === "") {
          return "Inserisci l'ID utente del peer.";
        }
        return value === $("my-user").value.trim() ? "L'ID del peer deve essere diverso dal tuo." : "";
      }
    },
    {
      input: $("sync-folder"),
      message: function (value) {
        return value === "" ? "Indica la cartella da sincronizzare." : "";
      }
    }
  ];

  // Controlla tutti i campi, mostra gli errori e restituisce il PRIMO campo non valido
  // (così si può portare il focus lì), oppure null se è tutto a posto.
  function validateSetup() {
    var firstInvalid = null;
    checks.forEach(function (check) {
      var text = check.message(check.input.value.trim());
      if (text) {
        showError(check.input, text);
        firstInvalid = firstInvalid || check.input;
      } else {
        clearError(check.input);
      }
    });
    return firstInvalid;
  }

  // Appena l'utente corregge un campo, il suo errore sparisce.
  checks.forEach(function (check) {
    check.input.addEventListener("input", function () {
      clearError(check.input);
    });
  });

  // --- Iscrizione ---

  var meChip = $("me-chip"); // il riquadro "Tu" in cima alla scheda
  var enrollState = "pending";

  // Riquadro "Tu": icona e testo seguono lo stato dell'iscrizione.
  function updateChip() {
    var user = $("my-user").value.trim() || "—";
    var look = {
      ok: ["#i-circle-check", user + " · iscrizione caricata"],
      pending: ["#i-loader", "Caricamento dell'iscrizione…"],
      error: ["#i-alert-circle", "Iscrizione non caricata: apri le impostazioni avanzate"]
    }[enrollState];
    meChip.className = "chip chip--" + enrollState;
    $("me-chip-icon").querySelector("use").setAttribute("href", look[0]);
    $("me-chip-text").textContent = look[1];
  }

  // Se cambi il nome nelle impostazioni avanzate, il riquadro lo segue.
  $("my-user").addEventListener("input", updateChip);

  // state: "ok" | "error" | "pending". Cambia testo, colore e abilitazione del pulsante finale.
  function setEnrollment(state, text) {
    enrolled = state === "ok";
    enrollState = state;
    enrollStatus.textContent = text;
    enrollStatus.classList.remove("status--success", "status--error", "status--pending");
    enrollStatus.classList.add(state === "ok" ? "status--success" : state === "pending" ? "status--pending" : "status--error");
    startButton.disabled = !enrolled;
    updateChip();
  }

  // Esito di una richiesta d'iscrizione al backend
  function enrollWith(request) {
    setEnrollment("pending", "Iscrizione in corso…");
    request.then(function (result) {
      setEnrollment("ok", result.text);
    }, function (error) {
      setEnrollment("error", error.text);
    });
  }

  $("register-btn").addEventListener("click", function () {
    if ($("mw-dir").value.trim() === "" || $("my-user").value.trim() === "") {
      setEnrollment("error", "Indica la cartella del middleware e il tuo ID utente.");
      return;
    }
    enrollWith(backend.enrollFromMiddleware($("mw-dir").value.trim(), $("my-user").value.trim()));
  });

  // L'area del codice cresce con il testo grazie al CSS (field-sizing). Per i browser che non lo
  // conoscono, la facciamo crescere noi a ogni modifica: prima la riduciamo, poi le diamo
  // l'altezza di tutto il contenuto (scrollHeight) più il bordo.
  if (!(window.CSS && CSS.supports("field-sizing", "content"))) {
    $("enroll-blob").addEventListener("input", function () {
      var area = $("enroll-blob");
      area.style.height = "auto";
      area.style.height = (area.scrollHeight + area.offsetHeight - area.clientHeight) + "px";
    });
  }

  // Carica il codice scritto nel campo. La usano sia "Carica codice" sia "Carica da file…":
  // il controllo del formato base64 lo fa il backend, quindi l'errore è lo stesso nei due casi.
  function loadBlobFromField() {
    var blob = $("enroll-blob").value.trim();   // trim toglie spazi e "a capo" all'inizio e alla fine
    if (blob === "") {
      setEnrollment("error", "Incolla prima il codice di registrazione.");
      return;
    }
    enrollWith(backend.enrollFromBlob(blob));
  }

  $("load-blob-btn").addEventListener("click", loadBlobFromField);

  // "Carica da file…": il pulsante apre la finestra di scelta del file del sistema, cioè il
  // campo <input type="file"> nascosto. Un browser non può leggere i file del computer da solo:
  // legge solo quello che l'utente sceglie in questa finestra.
  $("blob-file-btn").addEventListener("click", function () {
    $("blob-file").click();
  });

  // Quando l'utente ha scelto un file (evento "change"):
  //   1. file.text() lo legge come testo (è una Promise: il risultato arriva dopo);
  //   2. il testo va nel campo, così si vede cosa è stato caricato;
  //   3. l'evento "input" fa crescere il campo anche nei browser senza field-sizing;
  //   4. si carica il codice come con "Carica codice".
  $("blob-file").addEventListener("change", function () {
    var input = $("blob-file");
    var file = input.files[0];
    if (!file) {
      return;                                     // finestra chiusa senza scegliere niente
    }
    file.text().then(function (text) {
      var area = $("enroll-blob");
      area.value = text.trim();
      area.dispatchEvent(new Event("input"));
      loadBlobFromField();
    }, function () {
      setEnrollment("error", "Non riesco a leggere il file " + file.name + ".");
    });
    // Svuota la scelta: così si può ricaricare lo stesso file (altrimenti "change" non scatta)
    input.value = "";
  });

  // --- Invio del modulo: ingresso nell'app ---

  // Stato della connessione nella barra in alto: "pending" | "success" | "error".
  function setConnection(state, text) {
    var el = $("connection-status");
    el.classList.remove("status--success", "status--error", "status--pending");
    el.classList.add("status--" + state);
    $("connection-text").textContent = text;
  }

  function startApp(config) {
    $("my-name").textContent = config.myUser;
    $("peer-name").textContent = config.peerUser;
    $("peer-avatar").textContent = (config.peerUser.charAt(0) || "?").toUpperCase(); // iniziale nel cerchio
    $("drop-peer").textContent = config.peerUser; // "...condividerli con bob"
    $("folder-path").value = config.folder;

    $("setup-view").hidden = true;
    $("app-view").hidden = false;
    // L'interruttore del tema passa dalla scheda di configurazione alla barra delle schede:
    // appendChild SPOSTA l'elemento (non lo copia), quindi resta un solo interruttore e
    // continua a funzionare, con i suoi ascoltatori.
    document.querySelector(".tabbar").appendChild($("theme-toggle"));
    selectTab(tabs[0], false); // si parte sempre dalla Chat
    window.scrollTo(0, 0);

    // Porta il focus sul titolo della nuova schermata: un lettore di schermo la annuncia,
    // e chi usa la tastiera riparte da lì invece che dal punto in cui si trovava.
    var title = $("app-title");
    title.tabIndex = -1;
    title.focus();

    // Finché il backend non annuncia la connessione (evento "connection", sezione 9),
    // chat e aggiunta di file restano disattivate, come nell'app originale.
    setConnectedControls(false);
    setConnection("pending", config.isHost ? "In attesa della connessione" : "Connessione in corso");

    // Il backend restituisce i file della cartella, la cronologia e il pad L1
    backend.start(config).then(function (state) {
      state.history.forEach(showHistoryItem);
      state.files.forEach(function (file) {
        tbody.appendChild(createFileRow(file));
      });
      updateSummary();
      setPad(state.pad);
    });
  }

  setupForm.addEventListener("submit", function (event) {
    event.preventDefault(); // niente invio "vero" del modulo: la pagina non si ricarica
    if (!enrolled) {
      setEnrollment("error", "Completa prima la registrazione.");
      return;
    }
    var firstInvalid = validateSetup();
    if (firstInvalid) {
      // Un campo con errore può stare nelle impostazioni avanzate, chiuse: le apriamo,
      // altrimenti l'utente vedrebbe solo che non succede nulla.
      var group = firstInvalid.closest("details");
      if (group) {
        group.open = true;
      }
      firstInvalid.focus();
      return;
    }

    var isHost = getRole() === "host";
    startApp({
      isHost: isHost,
      peerIp: isHost ? "" : peerIpInput.value.trim(),
      myUser: $("my-user").value.trim(),
      peerUser: $("peer-user").value.trim(),
      folder: $("sync-folder").value.trim(),
      mwDir: $("mw-dir").value.trim()
    });
  });

  // ==========================================================================
  // 7. CHAT
  // Invio di messaggi e file con scelta del livello, pad L1 e stato di ogni messaggio.
  // ==========================================================================

  var chatForm = $("chat-form");
  var chatInput = $("chat-message");
  var chatLevelGroup = $("chat-level-group"); // il <fieldset> con i tre radio del livello
  var chatFileInput = $("chat-file");
  var messageList = $("message-list");
  var messageLog = $("message-log");
  var padMeter = $("l1-budget");

  // Descrizione sotto il selettore: cambia insieme al livello scelto.
  // I testi seguono il paper (sezioni 2.2 e 5): L1 è il livello più alto ma è lento, consuma
  // il pad e non si ripara dopo una compromissione del dispositivo.
  var LEVEL_DESCRIPTIONS = {
    1: "Il livello più alto, ma lento e a consumo: usa il pad L1 in proporzione ai dati. Adatto solo a elementi piccoli e sensibili, come chiavi e password.",
    2: "Veloce (circa 1 s) per messaggi e file di qualsiasi dimensione. Non consuma il pad L1.",
    3: "Come L2, in più si ripara dopo una compromissione del dispositivo. Non consuma il pad L1."
  };

  // Livello scelto nel selettore: .value su un gruppo di radio restituisce quello spuntato.
  function getChatLevel() {
    return Number(chatForm.elements.level.value);
  }

  var slideLevelThumb = createThumb(chatLevelGroup.querySelector(".seg"), ".seg__item:has(input:checked)");

  chatForm.addEventListener("change", function (event) {
    if (event.target.name === "level") {
      slideLevelThumb();
      $("chat-level-desc").textContent = LEVEL_DESCRIPTIONS[getChatLevel()];
      updateChatCost();
    }
  });

  // Costo stimato del messaggio che si sta scrivendo, solo a L1 (paper: RQ3, costo per elemento).
  function updateChatCost() {
    var cost = $("chat-cost");
    var text = chatInput.value.trim();
    cost.hidden = getChatLevel() !== 1 || text === "";
    if (cost.hidden) {
      return;
    }
    var estimate = backend.estimate("message", utf8Length(text), 1);
    cost.textContent = estimate.padSend > padRemaining
      ? "Il pad non basta: servono circa " + formatKiB(estimate.padSend) + ", ne restano " + formatKiB(padRemaining) + "."
      : "Questo messaggio: circa " + formatKiB(estimate.padSend) + " di pad e " + formatSeconds(estimate.seconds) + ".";
  }

  chatInput.addEventListener("input", updateChatCost);

  // --- Pad L1 ---
  // Il livello L1 consuma "pad", una scorta di chiavi che si esaurisce e si ricarica solo
  // rinnovando l'iscrizione in sede (paper, sezioni 2.2 e 5). Il valore lo dà il backend.

  var padRemaining = 0;

  function setPad(pad) {
    padRemaining = pad.remaining;
    var text = formatKiB(pad.remaining) + " su " + Math.round(pad.total / 1024) + " KiB";
    padMeter.max = pad.total;
    padMeter.low = pad.total * 0.2;  // sotto il 20% la barra diventa rossa...
    padMeter.high = pad.total * 0.5; // ...sotto il 50% ambra
    padMeter.optimum = pad.total;
    padMeter.value = pad.remaining;  // il <meter> cambia la barra, e il suo colore
    padMeter.textContent = text;     // testo di ripiego per i browser che non supportano <meter>
    $("l1-budget-text").textContent = text;
    updateChatCost();
  }

  // --- Costruzione dei messaggi (come per le righe della tabella: createElement + textContent) ---

  // Separatore di giorno: "Oggi" o la data
  function dayLabel(date) {
    var today = new Date();
    return date.toDateString() === today.toDateString()
      ? "Oggi"
      : pad2(date.getDate()) + "/" + pad2(date.getMonth() + 1) + "/" + date.getFullYear();
  }

  function createTime(date) {
    var time = document.createElement("time");
    time.dateTime = date.toISOString();
    time.textContent = pad2(date.getHours()) + ":" + pad2(date.getMinutes());
    return time;
  }

  function createBadge(level, received) {
    var badge = document.createElement("span");
    setBadge(badge, level);
    if (received) {
      // Per i messaggi ricevuti il livello mostrato è quello attestato dal middleware, non quello
      // dichiarato dal mittente (paper, sezione 4.1): il backend dà quello attestato.
      badge.title = "Livello attestato dal middleware";
    }
    return badge;
  }

  function appendMessage(item) {
    messageList.appendChild(item);
    messageLog.scrollTop = messageLog.scrollHeight; // scorre in fondo, sul messaggio nuovo
    $("chat-panel").scrollTop = $("chat-panel").scrollHeight; // su schermi molto bassi scorre il pannello
  }

  // --- Guida ai livelli: si apre in una finestra ---

  var helpDialog = $("help-dialog");

  $("level-help-btn").addEventListener("click", function () {
    helpDialog.showModal(); // Esc e il pulsante "Chiudi" la chiudono da soli
  });

  // Anche un clic sullo sfondo oscurato la chiude: in quel caso il bersaglio del clic è il
  // <dialog> stesso (il contenuto sta tutto dentro il <form>, che ha il margine interno).
  helpDialog.addEventListener("click", function (event) {
    if (event.target === helpDialog) {
      helpDialog.close();
    }
  });

  // Il testo di un messaggio con file. Per un file ricevuto c'è il pulsante "Salva".
  function fileMessageBody(kind, file) {
    var body = document.createElement("p");
    body.className = "message__text";
    var name = document.createElement("strong");
    name.textContent = file.name;
    body.append(document.createTextNode(kind === "mine" ? "Hai inviato un file: " : "Ha inviato un file: "),
      name, document.createTextNode(" (" + formatSize(file.size) + ")"));
    if (kind === "peer" && file.id) {
      var save = document.createElement("button");
      save.type = "button";
      save.className = "message__save";
      save.textContent = "Salva";
      save.addEventListener("click", function () {
        backend.saveReceivedFile(file.id).catch(function (error) {
          addSystemMessage("File non salvato (" + file.name + "): " + error.text, true);
        });
      });
      body.append(document.createTextNode(" "), save);
    }
    return body;
  }

  // Aggiunge un messaggio e lo restituisce.
  // kind: "mine" (inviato da me) o "peer" (ricevuto).
  // options: { text, file: { id, name, size }, time (data), sendingSeconds (durata stimata dell'invio) }
  function addChatMessage(kind, level, options) {
    var item = document.createElement("li");
    item.className = "message message--" + kind + (options.file ? " message--file" : "");
    item.dataset.level = String(level);

    var body;
    if (options.file) {
      body = fileMessageBody(kind, options.file);
    } else {
      body = document.createElement("p");
      body.className = "message__text";
      body.textContent = options.text;
    }

    // Dopo il testo (sulla stessa riga se c'è posto, altrimenti sotto): orario e livello,
    // e per i miei messaggi lo stato dell'invio.
    var meta = document.createElement("p");
    meta.className = "message__meta";
    // Chi scrive lo dicono a vista il lato e il colore del fumetto; ai lettori di schermo
    // serve il nome scritto, quindi lo mettiamo in un elemento visibile solo a loro.
    var author = document.createElement("span");
    author.className = "visually-hidden";
    author.textContent = (kind === "mine" ? "Tu" : peerName()) + ", ";
    var badge = createBadge(level, kind === "peer");
    var time = createTime(options.time || new Date());
    if (kind === "mine") {
      meta.append(author, badge, time);
      if (options.sendingSeconds) {
        // Nessuna spunta "consegnato": il protocollo non prevede conferme di consegna.
        // Si mostra solo l'invio in corso, con la durata stimata, poi l'esito.
        var state = document.createElement("span");
        state.className = "message__state";
        state.append(createIcon("loader", "icon--sm"),
          document.createTextNode("Invio… " + formatSeconds(options.sendingSeconds)));
        meta.appendChild(state);
      }
    } else {
      meta.append(author, badge, time);   // stesso ordine dei miei: prima il livello, poi l'ora
    }

    item.append(body, meta);
    appendMessage(item);
    return item;
  }

  // Esito dell'invio di un mio messaggio: se riesce sparisce la scritta "Invio…",
  // se fallisce il fumetto diventa rosso e mostra il motivo.
  function finishMessage(item, error) {
    var state = item.querySelector(".message__state");
    if (!error) {
      state.remove();
      return;
    }
    item.classList.add("message--failed");
    state.textContent = "";
    state.append(createIcon("alert-triangle", "icon--sm"), document.createTextNode("Non inviato: " + error.text));
  }

  // Avvisi dell'applicazione (errori, file sincronizzati...): una riga centrale e discreta.
  // isError: true per gli avvisi da notare (in rosso).
  function addSystemMessage(text, isError, time) {
    var item = document.createElement("li");
    item.className = "message message--system" + (isError ? " message--alert" : "");
    var body = document.createElement("p");
    body.textContent = text;
    item.append(createTime(time || new Date()), body);
    appendMessage(item);
  }

  // Un elemento della cronologia data dal backend all'avvio
  function showHistoryItem(entry) {
    if (entry.kind === "day") {
      var item = document.createElement("li");
      item.className = "message message--day";
      var time = document.createElement("time");
      time.dateTime = entry.time.toISOString().slice(0, 10);
      time.textContent = dayLabel(entry.time);
      item.appendChild(time);
      appendMessage(item);
    } else if (entry.kind === "system") {
      addSystemMessage(entry.text, false, entry.time);
    } else {
      addChatMessage(entry.kind, entry.level, { text: entry.text, file: entry.file, time: entry.time });
    }
  }

  // Messaggio di pad insufficiente: niente viene inviato e niente si spende.
  function padError(error) {
    addSystemMessage("Non inviato: servono circa " + formatKiB(error.needed) + " di pad L1, ne restano " +
      formatKiB(error.remaining) + ". Scegli L2 o L3.", true);
  }

  // --- Invio di un messaggio di testo ---

  chatForm.addEventListener("submit", function (event) {
    event.preventDefault();
    var text = chatInput.value.trim();
    if (text === "") {
      chatInput.value = ""; // un messaggio di soli spazi non si invia
      return;
    }

    var level = getChatLevel();
    var estimate = backend.estimate("message", utf8Length(text), level);
    var item = addChatMessage("mine", level, { text: text, sendingSeconds: estimate.seconds });
    chatInput.value = "";
    updateChatCost();
    chatInput.focus();

    backend.sendMessage(text, level).then(function () {
      finishMessage(item);
    }, function (error) {
      if (error.code === "pad") {
        // Il pad non basta: il backend rifiuta subito, prima di spendere qualcosa. Il fumetto sparisce
        // e il testo torna nel campo: si può cambiare livello e riprovare.
        item.remove();
        chatInput.value = text;
        updateChatCost();
        padError(error);
      } else {
        finishMessage(item, error);
      }
    });
  });

  // --- Invio di un file ---

  $("send-file-btn").addEventListener("click", function () {
    chatFileInput.click();
  });

  chatFileInput.addEventListener("change", function () {
    var file = chatFileInput.files[0];
    chatFileInput.value = ""; // permette di scegliere di nuovo lo stesso file
    if (!file) {
      return;
    }

    var level = getChatLevel();
    var estimate = backend.estimate("file", file.size, level);
    var item = addChatMessage("mine", level, {
      file: { name: file.name, size: file.size },
      sendingSeconds: estimate.seconds
    });
    backend.sendChatFile(file, level).then(function () {
      finishMessage(item);
    }, function (error) {
      if (error.code === "pad") {
        item.remove();
        padError(error);
      } else {
        finishMessage(item, error);
      }
    });
  });

  // --- Attivazione dei controlli ---

  // Chat e azioni sulla cartella funzionano solo a connessione stabilita.
  function setConnectedControls(enabled) {
    connected = enabled;
    [chatInput, $("send-btn"), $("send-file-btn"), chatLevelGroup, $("add-files-btn"), $("sync-now-btn"), dropZone]
      .forEach(function (el) {
        el.disabled = !enabled;
      });
    updateRowActions(); // "Elimina" e "Cambia livello" dipendono anche dalla riga selezionata
  }

  // ==========================================================================
  // 8. CARTELLA: LIVELLO DEI FILE, SINCRONIZZAZIONE, PERCORSO
  // ==========================================================================

  // --- Cambio di livello di un file esistente ---
  // Ricorda: i livelli sono ordinati L1 > L2 > L3, quindi ALZARE il livello vuol dire andare
  // verso L1, cioè verso il NUMERO PIÙ BASSO (paper, sezione 2.2).
  // Regola (paper, sezione 3.3): chiunque può alzare il livello di un file; abbassarlo può farlo
  // solo chi ha impostato il livello attuale, così nessuno può indebolire una scelta dell'altro.

  changeLevelButton.addEventListener("click", function () {
    if (!selectedRow) {
      return;
    }
    levelRow = selectedRow;
    openLevelDialog("change", selectedRow.dataset.path, Number(selectedRow.dataset.level));
  });

  function applyLevelChange(row, newLevel) {
    var name = row.dataset.path;
    var oldLevel = Number(row.dataset.level);
    if (newLevel === oldLevel) {
      return; // nessun cambiamento
    }

    // Il dialog non lascia scegliere un livello vietato; il controllo resta per sicurezza.
    var raising = newLevel < oldLevel; // numero più basso = livello più alto
    if (!raising && row.dataset.setby !== "me") {
      logFolder("Non puoi abbassare il livello di " + name + ": l'ha scelto " + peerName() + ".", "error");
      return;
    }

    // Il cambio è un piccolo messaggio che viaggia al nuovo livello (paper, sezione 3.3):
    // il file non viene inviato di nuovo. A L1 costa quindi poco pad.
    setFolderStatus("Cambio di livello di " + name + " in corso…", "pending");
    backend.setFileLevel(name, newLevel).then(function () {
      if (row.isConnected) {
        setRowLevel(row, newLevel, "me"); // da ora il livello attuale l'ho impostato io
      }
      logFolder(name + ": livello " + LEVEL_LABELS[oldLevel] + " → " + LEVEL_LABELS[newLevel]);
    }, function (error) {
      logFolder("Livello di " + name + " non cambiato: " + error.text, "error");
    });
  }

  // --- Sincronizzazione ---
  // Invia i file "in attesa" e riprova quelli non inviati.

  var syncing = false;

  function syncNow() {
    if (syncing || !connected) {
      return;
    }
    syncing = true;
    $("sync-now-btn").disabled = true;
    $("sync-now-btn").classList.add("is-spinning"); // l'icona gira finché dura la sincronizzazione
    setFolderStatus("Sincronizzazione in corso…", "pending");

    // I file da inviare: quelli in attesa e quelli non inviati.
    var queue = Array.prototype.filter.call(tbody.querySelectorAll("tr"), function (row) {
      return row.dataset.state === "pending" || row.dataset.state === "failed";
    });

    Promise.all(queue.map(sendRow)).then(function (results) {
      var synced = results.filter(Boolean).length;
      var failed = queue.filter(function (row) {
        return row.isConnected && row.dataset.state === "failed";
      });
      updateSummary(); // aggiorna anche "Ultimo controllo"

      syncing = false;
      $("sync-now-btn").disabled = !connected;
      $("sync-now-btn").classList.remove("is-spinning");

      var parts = [];
      if (synced > 0) {
        parts.push(synced + (synced === 1 ? " file sincronizzato" : " file sincronizzati"));
      }
      if (failed.length > 0) {
        parts.push(failureSummary(failed));
      }
      logFolder(parts.length > 0 ? parts.join(", ") : "Tutto già sincronizzato", failed.length > 0 ? "error" : "success");
    });
  }

  $("sync-now-btn").addEventListener("click", syncNow);

  $("auto-sync").addEventListener("change", function (event) {
    if (event.target.checked) {
      syncNow(); // riattivandola, i file in attesa partono subito (solo se connessi)
    } else {
      setFolderStatus("Sincronizzazione automatica disattivata", "pending");
    }
  });

  // --- Percorso della cartella ---

  $("change-folder-btn").addEventListener("click", function () {
    var current = $("folder-path").value;
    // Un browser non può sfogliare le cartelle del computer (il percorso appartiene alla
    // macchina dove gira il backend): per ora il nuovo percorso si scrive in una finestra di sistema.
    var next = window.prompt("Nuovo percorso della cartella condivisa (sul computer dove gira l'applicazione):", current);
    if (next === null) {
      return; // "Annulla"
    }
    next = next.trim();
    if (next === "") {
      logFolder("Percorso non cambiato: non può essere vuoto.", "error");
    } else if (next !== current) {
      backend.changeFolder(next).then(function () {
        $("folder-path").value = next;
        logFolder("Cartella cambiata in: " + next);
      }, function (error) {
        logFolder("Percorso non cambiato: " + error.text, "error");
      });
    }
  });

  $("open-folder-btn").addEventListener("click", function () {
    // Aprire una cartella sul computer è compito del backend: il browser non può farlo.
    backend.openFolder().catch(function (error) {
      setFolderStatus(error.text, "pending");
    });
  });

  // ==========================================================================
  // 9. EVENTI DAL BACKEND
  // Arrivano quando succede qualcosa dall'altra parte: connessione, messaggi, azioni del peer.
  // ==========================================================================

  var wasConnected = false; // per scrivere "di nuovo connesso" dopo una disconnessione

  backend.on("connection", function (event) {
    if (event.state === "connected") {
      setConnection("success", "Connesso");
      setConnectedControls(true);
      if (wasConnected) {
        addSystemMessage("Di nuovo connesso a " + peerName() + ".");
        if ($("auto-sync").checked) {
          syncNow(); // invia ciò che era rimasto indietro durante la disconnessione
        }
      }
      wasConnected = true;
    } else if (event.state === "lost") {
      setConnection("error", "Disconnesso");
      setConnectedControls(false);
      addSystemMessage("Connessione con " + peerName() + " persa: chat e cartella sono ferme finché non vi riconnettete.", true);
    } else {
      setConnection("pending", event.state === "waiting" ? "In attesa della connessione" : "Connessione in corso");
    }
  });

  backend.on("pad", setPad);

  backend.on("message", function (event) {
    addChatMessage("peer", event.level, { text: event.text, file: event.file });
    // Il livello scritto dal mittente non coincide con quello attestato: vale quello attestato
    // (paper, sezione 4.1), e l'utente lo deve sapere.
    if (event.claimedLevel && event.claimedLevel !== event.level) {
      addSystemMessage("Il messaggio di " + peerName() + " dichiarava " + LEVEL_LABELS[event.claimedLevel] +
        ", ma il middleware attesta " + LEVEL_LABELS[event.level] + ": vale " + LEVEL_LABELS[event.level] + ".", true);
    }
  });

  backend.on("rejected", function (event) {
    addSystemMessage("Rifiutato un elemento inviato da " + event.from + ": accetti messaggi e file solo da " +
      peerName() + ".", true);
  });

  backend.on("unreadable", function (event) {
    addSystemMessage("Un elemento " + LEVEL_LABELS[event.level] + " di " + peerName() +
      " non si può aprire: " + event.text + ".", true);
  });

  backend.on("file-level", function (event) {
    var row = findRow(event.path);
    if (!row) {
      return;
    }
    var oldLevel = Number(row.dataset.level);
    setRowLevel(row, event.level, "peer"); // ora il livello attuale l'ha scelto il peer
    logFolder(peerName() + " ha cambiato il livello di " + event.path + ": " +
      LEVEL_LABELS[oldLevel] + " → " + LEVEL_LABELS[event.level]);
  });

  backend.on("file-added", function (event) {
    putRow(createFileRow({
      path: event.path, size: event.size, level: event.level, setBy: "peer", state: "ok", mtime: event.mtime
    }));
    updateSummary();
    logFolder(peerName() + " ha aggiunto " + event.path + " (" + LEVEL_LABELS[event.level] + ")");
  });

  // ==========================================================================
  // Avvio della pagina
  // ==========================================================================

  updateRole();

  // L'iscrizione si carica da sola all'apertura della pagina, come faceva l'app originale con
  // --blob-file. I due metodi manuali nelle impostazioni avanzate servono se questa non riesce.
  enrollWith(backend.loadEnrollment());

  updateSummary();
})();
