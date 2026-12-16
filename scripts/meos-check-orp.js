#!/usr/bin/env node
"use strict";

const { loadEnv } = require("../modules/db");
const { OrpMeosStore } = require("../modules/meos-store-orp");

async function check() {
  loadEnv();
  const ids = String(process.env.MEOS_ORP_DISCORD_IDS || "").split(/[,\s]+/).filter(Boolean);
  if (!ids.length || ids.some(id => !/^\d{17,20}$/.test(id))) {
    console.error("Controleer MEOS_ORP_DISCORD_IDS. Vul een of meer Discord-gebruikers-ID’s in.");
    process.exitCode = 1;
    return;
  }
  const health = await new OrpMeosStore().sourceHealth();
  console.log(health.message);
  if (!health.ok) process.exitCode = 1;
  else console.log("Zoekopdracht geslaagd. Controleer het gekoppelde account na de herstart in MEOS.");
}

check().catch(() => {
  console.error("De controle kon niet starten. Controleer de MEOS-configuratie.");
  process.exitCode = 1;
});
