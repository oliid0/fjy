import { useEffect, useState } from "react";

import { defaultLang, isLanguageLoaded, languages, setLanguage } from "../i18n";

import type { ReactElement } from "react";

import type { Language } from "../i18n";

interface Props {
  langCode: Language["code"];
  children: ReactElement;
}

export const InitializeApp = (props: Props) => {
  const [loading, setLoading] = useState(
    () => !isLanguageLoaded(props.langCode),
  );

  useEffect(() => {
    const updateLang = async () => {
      await setLanguage(currentLang);
      setLoading(false);
    };
    const currentLang =
      languages.find((lang) => lang.code === props.langCode) || defaultLang;
    updateLang();
  }, [props.langCode]);

  return loading ? null : props.children;
};
