// Separated data module: Doa Templates & Amalan Harian (public & offline-safe)

export const DOA_CATEGORIES = [
  "Keluarga",
  "Pasangan",
  "Jodoh",
  "Zuriat",
  "Kesihatan",
  "Rezeki",
  "Keampunan",
  "Kejayaan",
  "Umum"
];

export const DOA_TEMPLATES = [
  {
    id: 1,
    title: "Doa Untuk Ibu dan Ayah",
    category: "Keluarga",
    content:
      "Ya Allah, ampunilah dosa kedua ibu bapaku, rahmatilah mereka berdua sebagaimana mereka mendidikku sewaktu kecil. Kurniakanlah kepada mereka kesihatan yang baik, ketenangan hati, dan syurga-Mu."
  },
  {
    id: 2,
    title: "Doa Untuk Pasangan",
    category: "Pasangan",
    content:
      "Ya Allah, berkatilah hubungan kami, lembutkanlah hati kami untuk saling menyayangi dan memahami kerana-Mu, serta jadikanlah rumah tangga kami sumber sakinah, mawaddah dan rahmah."
  },
  {
    id: 3,
    title: "Doa Untuk Anak-Anak",
    category: "Keluarga",
    content:
      "Ya Allah, jadikanlah anak-anakku anak yang soleh dan solehah, taat kepada-Mu dan berbakti kepada kedua ibu bapanya. Lindungilah mereka serta kurniakanlah ilmu yang bermanfaat."
  },
  {
    id: 4,
    title: "Doa Memohon Jodoh",
    category: "Jodoh",
    content:
      "Ya Allah, kurniakanlah kepadaku pasangan hidup yang beriman, berakhlak mulia, dan mampu membimbingku menuju keredhaan-Mu pada waktu yang terbaik menurut ketentuan-Mu."
  },
  {
    id: 5,
    title: "Doa Memohon Zuriat",
    category: "Zuriat",
    content:
      "Ya Allah, kurniakanlah kepada kami zuriat yang baik, sihat, dan soleh sebagai penyejuk mata kami. Sesungguhnya Engkau Maha Mendengar segala doa."
  },
  {
    id: 6,
    title: "Doa Kesembuhan",
    category: "Kesihatan",
    content:
      "Ya Allah, Tuhan sekalian manusia, hilangkanlah kesakitan ini dan sembuhkanlah dengan kesembuhan yang sempurna tanpa meninggalkan sebarang penyakit."
  },
  {
    id: 7,
    title: "Doa Murah Rezeki",
    category: "Rezeki",
    content:
      "Ya Allah, luaskanlah rezekiku yang halal lagi diberkati, cukupkanlah keperluanku dengan kurniaan-Mu, dan jauhkanlah diriku daripada rezeki yang haram serta bebanan hutang."
  },
  {
    id: 8,
    title: "Doa Keampunan",
    category: "Keampunan",
    content:
      "Ya Allah, ampunilah segala dosaku yang lalu dan yang akan datang, yang tersembunyi mahupun yang nyata. Terimalah taubatku dan tetapkanlah hatiku di atas ketaatan."
  },
  {
    id: 9,
    title: "Doa Kejayaan Dunia dan Akhirat",
    category: "Kejayaan",
    content:
      "Ya Allah, kurniakanlah kepada kami kebaikan di dunia dan kebaikan di akhirat, permudahkanlah segala urusan kami, dan lindungilah kami daripada azab neraka."
  },
  {
    id: 10,
    title: "Doa Untuk Keluarga dan Sahabat",
    category: "Keluarga",
    content:
      "Ya Allah, peliharalah seluruh ahli keluargaku dan sahabat-sahabatku di mana sahaja mereka berada. Satukanlah hati kami dalam kebaikan dan permudahkanlah urusan hidup mereka."
  }
];

export const AMALAN_HARIAN = [
  {
    id: 1,
    title: "Istighfar",
    category: "Zikir Asas",
    arabic: "أَسْتَغْفِرُ اللَّهَ الْعَظِيمَ",
    transliteration: "Astaghfirullahal 'Azim",
    translation: "Aku memohon keampunan kepada Allah Yang Maha Agung.",
    target: 33
  },
  {
    id: 2,
    title: "Selawat Ke Atas Nabi SAW",
    category: "Zikir Asas",
    arabic: "اللَّهُمَّ صَلِّ عَلَى مُحَمَّدٍ وَعَلَى آلِ مُحَمَّدٍ",
    transliteration: "Allahumma salli 'ala Muhammad wa 'ala ali Muhammad",
    translation: "Ya Allah, limpahkanlah selawat ke atas Nabi Muhammad dan keluarga baginda.",
    target: 10
  },
  {
    id: 3,
    title: "Tasbih",
    category: "Zikir Asas",
    arabic: "سُبْحَانَ اللَّهِ",
    transliteration: "Subhanallah",
    translation: "Maha Suci Allah.",
    target: 33
  },
  {
    id: 4,
    title: "Tahmid",
    category: "Zikir Asas",
    arabic: "الْحَمْدُ لِلَّهِ",
    transliteration: "Alhamdulillah",
    translation: "Segala puji bagi Allah.",
    target: 33
  },
  {
    id: 5,
    title: "Takbir",
    category: "Zikir Asas",
    arabic: "اللَّهُ أَكْبَرُ",
    transliteration: "Allahu Akbar",
    translation: "Allah Maha Besar.",
    target: 33
  },
  {
    id: 6,
    title: "Doa Selepas Solat",
    category: "Doa Harian",
    arabic: "رَبَّنَا آتِنَا فِي الدُّنْيَا حَسَنَةً وَفِي الْآخِرَةِ حَسَنَةً وَقِنَا عَذَابَ النَّارِ",
    transliteration: "Rabbana atina fid-dunya hasanatan wa fil-akhirati hasanatan wa qina 'adhaban-nar",
    translation:
      "Wahai Tuhan kami, berilah kami kebaikan di dunia dan kebaikan di akhirat, serta peliharalah kami daripada azab neraka. (Al-Baqarah: 201)",
    target: 1
  },
  {
    id: 7,
    title: "Zikir Pagi",
    category: "Pagi & Petang",
    arabic: "أَصْبَحْنَا وَأَصْبَحَ الْمُلْكُ لِلَّهِ وَالْحَمْدُ لِلَّهِ",
    transliteration: "Asbahna wa asbahal-mulku lillahi wal-hamdu lillah",
    translation: "Kami berpagi hari dan kerajaan adalah milik Allah, serta segala puji bagi Allah.",
    target: 1
  },
  {
    id: 8,
    title: "Zikir Petang",
    category: "Pagi & Petang",
    arabic: "أَمْسَيْنَا وَأَمْسَى الْمُلْكُ لِلَّهِ وَالْحَمْدُ لِلَّهِ",
    transliteration: "Amsayna wa amsal-mulku lillahi wal-hamdu lillah",
    translation: "Kami berpetang hari dan kerajaan adalah milik Allah, serta segala puji bagi Allah.",
    target: 1
  },
  {
    id: 9,
    title: "Doa Masuk Masjidil Haram",
    category: "Ibadah Haramain",
    arabic: "اللَّهُمَّ افْتَحْ لِي أَبْوَابَ رَحْمَتِكَ",
    transliteration: "Allahummaf-tah li abwaba rahmatik",
    translation: "Ya Allah, bukakanlah untukku pintu-pintu rahmat-Mu.",
    target: 1
  },
  {
    id: 10,
    title: "Doa Melihat Kaabah",
    category: "Ibadah Haramain",
    arabic: "اللَّهُمَّ زِدْ هَذَا الْبَيْتَ تَشْرِيفًا وَتَعْظِيمًا وَتَكْرِيمًا وَمَهَابَةً",
    transliteration: "Allahumma zid hadhal-bayta tashrifan wa ta'ziman wa takriman wa mahabah",
    translation: "Ya Allah, tambahkanlah kemuliaan, keagungan, penghormatan, dan kehebatan bagi Baitullah ini.",
    target: 1
  },
  {
    id: 11,
    title: "Doa Tawaf",
    category: "Ibadah Haramain",
    arabic: "رَبَّنَا آتِنَا فِي الدُّنْيَا حَسَنَةً وَفِي الْآخِرَةِ حَسَنَةً وَقِنَا عَذَابَ النَّارِ",
    transliteration: "Rabbana atina fid-dunya hasanatan wa fil-akhirati hasanatan wa qina 'adhaban-nar",
    translation: "Wahai Tuhan kami, berilah kami kebaikan di dunia dan kebaikan di akhirat, serta peliharalah kami daripada azab neraka.",
    target: 7
  },
  {
    id: 12,
    title: "Doa Saie",
    category: "Ibadah Haramain",
    arabic: "إِنَّ الصَّفَا وَالْمَرْوَةَ مِنْ شَعَائِرِ اللَّهِ",
    transliteration: "Innas-Safa wal-Marwata min sha'a'irillah",
    translation: "Sesungguhnya Safa dan Marwah itu sebahagian daripada syiar agama Allah. (Al-Baqarah: 158)",
    target: 7
  }
];
