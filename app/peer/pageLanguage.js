export function pageLanguage(catalog) {
  const preferences = navigator.languages?.length
    ? navigator.languages
    : [navigator.language || "en"];
  for (const preference of preferences) {
    const tag = preference.toLowerCase();
    const alternatives = /^zh(-|$)/.test(tag)
      ? [
          ...(!tag.includes("hans") && tag.endsWith("-hk") ? ["zh-hk"] : []),
          !tag.includes("hans") && /hant|-(tw|hk|mo)$/.test(tag)
            ? "zh-tw"
            : "zh-cn",
        ]
      : [tag.split("-")[0]];
    const language = [tag, ...alternatives].find((code) =>
      Object.hasOwn(catalog, code),
    );
    if (language) {
      document.documentElement.lang = language;
      return catalog[language];
    }
  }
  document.documentElement.lang = "en";
  return catalog.en;
}

const traditional = {
  title: "檔案快傳",
  upload: "上傳",
  download: "下載",
  gallery: "圖庫",
  camera: "相機",
  browse: "選擇檔案",
  connecting: "正在連線至白板…",
  waiting: "正在等待白板確認接收…",
  ready: "請選擇要傳到白板的檔案。",
  done: "檔案已送達。",
  rejected: "白板已拒絕或取消這次傳輸。",
  failed: "連線已結束。請確認兩部裝置在同一網路後重新掃碼。",
  receiving: "正在接收…",
  choose: "請選擇要下載的檔案。",
};

export const fileTransferMessages = {
  en: {
    title: "File transfer",
    upload: "Upload",
    download: "Download",
    gallery: "Photo library",
    camera: "Camera",
    browse: "Choose files",
    connecting: "Connecting to the whiteboard…",
    waiting: "Waiting for the whiteboard to accept…",
    ready: "Choose files to send to the whiteboard.",
    done: "Files delivered.",
    rejected: "The whiteboard declined or cancelled the transfer.",
    failed:
      "Check that both devices are on the same network, then scan the code again.",
    receiving: "Receiving file…",
    choose: "Choose a file to download.",
  },
  "zh-cn": {
    title: "文件快传",
    upload: "上传",
    download: "下载",
    gallery: "图库",
    camera: "相机",
    browse: "选择文件",
    connecting: "正在连接白板…",
    waiting: "正在等待白板确认接收…",
    ready: "请选择要传到白板的文件。",
    done: "文件已送达。",
    rejected: "白板已拒绝或取消本次传输。",
    failed: "请确认两台设备在同一网络后重新扫码。",
    receiving: "正在接收…",
    choose: "请选择要下载的文件。",
  },
  "zh-tw": traditional,
  "zh-hk": {
    ...traditional,
    title: "檔案傳送",
    failed: "請確認兩部裝置在同一網絡後重新掃碼。",
  },
  ja: {
    title: "ファイル転送",
    upload: "アップロード",
    download: "ダウンロード",
    gallery: "写真ライブラリ",
    camera: "カメラ",
    browse: "ファイルを選択",
    connecting: "ホワイトボードに接続中…",
    waiting: "ホワイトボードの承認を待っています…",
    ready: "ホワイトボードに送るファイルを選択してください。",
    done: "ファイルを送信しました。",
    rejected: "ホワイトボードが転送を拒否またはキャンセルしました。",
    failed:
      "両方の端末が同じネットワークに接続していることを確認し、コードを読み取り直してください。",
    receiving: "ファイルを受信中…",
    choose: "ダウンロードするファイルを選択してください。",
  },
  es: {
    title: "Transferencia de archivos",
    upload: "Subir",
    download: "Descargar",
    gallery: "Fototeca",
    camera: "Cámara",
    browse: "Elegir archivos",
    connecting: "Conectando con la pizarra…",
    waiting: "Esperando que la pizarra acepte…",
    ready: "Elige los archivos que quieres enviar a la pizarra.",
    done: "Archivos enviados.",
    rejected: "La pizarra rechazó o canceló la transferencia.",
    failed:
      "Comprueba que ambos dispositivos estén en la misma red y vuelve a escanear el código.",
    receiving: "Recibiendo archivo…",
    choose: "Elige un archivo para descargar.",
  },
  fr: {
    title: "Transfert de fichiers",
    upload: "Envoyer",
    download: "Télécharger",
    gallery: "Photothèque",
    camera: "Appareil photo",
    browse: "Choisir des fichiers",
    connecting: "Connexion au tableau…",
    waiting: "En attente de l’autorisation du tableau…",
    ready: "Choisissez les fichiers à envoyer au tableau.",
    done: "Fichiers envoyés.",
    rejected: "Le tableau a refusé ou annulé le transfert.",
    failed:
      "Vérifiez que les deux appareils sont sur le même réseau, puis scannez à nouveau le code.",
    receiving: "Réception du fichier…",
    choose: "Choisissez un fichier à télécharger.",
  },
};
