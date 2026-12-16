"use strict";

const basePeople = [
  {
    id: "ernie-nugz",
    name: "Ernie Nugz",
    gender: "M",
    bsn: "ORP-BSN-44499819",
    fingerprint: "ORP-V-38445989",
    birthDate: "17-03-1945",
    height: "171",
    status: "Geen signalering",
    licenses: ["Theorie", "Auto", "Motor", "Vrachtwagen", "Vaarbewijs", "Vliegbrevet"],
    vehicles: [
      { plate: "WFX 403", model: "BMX (velo)", impounded: "Nee", wok: "Nee", apkStatus: "Goedgekeurd", primaryColor: "Racing Blue", secondaryColor: "Black", pearlColor: "Light Blue", stolen: "Nee", stolenReason: "", stolenDate: "", serviceVehicle: "Nee", owner: "Ernie Nugz", vin: "ORP-BMX-403" },
      { plate: "OP-218-L", model: "Obey Oracle", impounded: "Nee", wok: "Nee", apkStatus: "Goedgekeurd", primaryColor: "Zwart", secondaryColor: "Wit", pearlColor: "Ice White", stolen: "Nee", stolenReason: "", stolenDate: "", serviceVehicle: "Nee", owner: "Ernie Nugz", vin: "ORP-ORA-218" },
      { plate: "AT-744", model: "Vapid Scout", impounded: "Ja", wok: "Nee", apkStatus: "Herkeuring nodig", primaryColor: "Donkerblauw", secondaryColor: "Wit", pearlColor: "Chrome", stolen: "Nee", stolenReason: "", stolenDate: "", serviceVehicle: "Nee", owner: "Ernie Nugz", vin: "ORP-SCT-744" },
      { plate: "NUGZ-91", model: "Dinka Blista", impounded: "Nee", wok: "Ja", apkStatus: "Afgekeurd", primaryColor: "Rood", secondaryColor: "Zwart", pearlColor: "Geen", stolen: "Nee", stolenReason: "", stolenDate: "", serviceVehicle: "Nee", owner: "Ernie Nugz", vin: "ORP-BLI-091" },
      { plate: "FST 017", model: "Shitzu Hakuchou", impounded: "Nee", wok: "Nee", apkStatus: "Goedgekeurd", primaryColor: "Wit", secondaryColor: "Blauw", pearlColor: "Silver", stolen: "Ja", stolenReason: "Aangifte diefstal bij Vespucci", stolenDate: "12 aug. 2026", serviceVehicle: "Nee", owner: "Ernie Nugz", vin: "ORP-HAK-017" }
    ],
    houses: [
      { location: "Mirror Park Boulevard 12", building: "Woning", status: "Actief" },
      { location: "Alta Street 4B", building: "Appartement", status: "Huur" }
    ],
    records: [
      { date: "27 jan. 2022", sanction: "PV", verbalist: "Matheo Van antwerpen", note: "Meneer reed 319 waar hij 130 mocht, voertuig word in beslag genomen." },
      { date: "6 dec. 2020", sanction: "Waarschuwing", verbalist: "Frank B.", note: "Onvolledige papieren bij verkeerscontrole." },
      { date: "27 nov. 2020", sanction: "PV", verbalist: "S. de Vries", note: "Niet opvolgen stopteken." },
      { date: "24 nov. 2020", sanction: "Notitie", verbalist: "Meldkamer", note: "Betrokken bij melding rond Legion Square." }
    ],
    notes: [
      { date: "27 jan. 2022", author: "Matheo Van antwerpen", note: "Meneer reed 319 waar hij 130 mocht, voertuig word in beslag genomen." },
      { date: "14 feb. 2021", author: "Recherche", note: "Controleer recente voertuigbewegingen bij opvolgende staandehouding." }
    ],
    fines: [
      { fine: "Snelheidsovertreding", amount: "EUR 1.250", writtenAt: "27 jan. 2022", writtenBy: "Matheo Van antwerpen" }
    ],
    arrestWarrants: []
  },
  {
    id: "mila-voss",
    name: "Mila Voss",
    gender: "V",
    bsn: "ORP-BSN-88420044",
    fingerprint: "ORP-V-12008842",
    birthDate: "04-08-1998",
    height: "168",
    status: "Aandacht",
    licenses: ["Theorie", "Auto", "Motor"],
    vehicles: [
      { plate: "MV-884", model: "Karin Sultan", impounded: "Nee", wok: "Nee", apkStatus: "Goedgekeurd", primaryColor: "Pearl White", secondaryColor: "Black", pearlColor: "Blue", stolen: "Nee", stolenReason: "", stolenDate: "", serviceVehicle: "Nee", owner: "Mila Voss", vin: "ORP-SUL-884" }
    ],
    houses: [{ location: "Vespucci Canals 8", building: "Appartement", status: "Actief" }],
    records: [{ date: "12 mei 2026", sanction: "Waarschuwing", verbalist: "OC Politie", note: "Onrustig gedrag tijdens voertuigcontrole." }],
    notes: [{ date: "12 mei 2026", author: "OC Politie", note: "Geen verdere actie nodig, wel noteren voor opvolging." }],
    fines: [],
    arrestWarrants: []
  },
  {
    id: "damian-kroes",
    name: "Damian Kroes",
    gender: "M",
    bsn: "ORP-BSN-31977012",
    fingerprint: "ORP-V-55093197",
    birthDate: "23-11-1987",
    height: "182",
    status: "Gezocht voor verhoor",
    licenses: ["Theorie", "Auto", "Vrachtwagen"],
    vehicles: [
      { plate: "DK-319", model: "Benefactor Schafter", impounded: "Nee", wok: "Nee", apkStatus: "Goedgekeurd", primaryColor: "Grijs", secondaryColor: "Zwart", pearlColor: "Geen", stolen: "Nee", stolenReason: "", stolenDate: "", serviceVehicle: "Nee", owner: "Damian Kroes", vin: "ORP-SCH-319" },
      { plate: "TRK 550", model: "MTL Pounder", impounded: "Nee", wok: "Nee", apkStatus: "Goedgekeurd", primaryColor: "Wit", secondaryColor: "Blauw", pearlColor: "Geen", stolen: "Nee", stolenReason: "", stolenDate: "", serviceVehicle: "Nee", owner: "Damian Kroes", vin: "ORP-PND-550" }
    ],
    houses: [],
    records: [{ date: "2 aug. 2026", sanction: "Signalering", verbalist: "Recherche", note: "Graag staandehouden voor verhoor in onderzoek Havengebied." }],
    notes: [{ date: "2 aug. 2026", author: "Recherche", note: "Niet aanhouden zonder OvJ-contact, tenzij heterdaad." }],
    fines: [{ fine: "Openstaande boete", amount: "EUR 600", writtenAt: "18 jul. 2026", writtenBy: "Verkeersteam" }],
    arrestWarrants: [
      {
        id: "AB-2026-0142",
        reason: "Verhoor in onderzoek Havengebied",
        issuedAt: "2 aug. 2026",
        issuedBy: "Recherche",
        priority: "Hoog",
        status: "Actief",
        instruction: "Staandehouden en overbrengen naar bureau voor verhoor."
      }
    ]
  }
];

module.exports = { buildDemoMeosPeople: () => structuredClone(basePeople) };
