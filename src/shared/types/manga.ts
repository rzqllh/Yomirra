export interface ReaderPreferences {
  imageFit: 'width' | 'contained';
  pageGap: 'none' | 'small' | 'comfortable';
  background: 'black' | 'mist' | 'system' | 'deepLagoon';
  toolbarBehavior: 'auto-hide' | 'always-visible';
  preloadIntensity: 'light' | 'balanced' | 'aggressive';
  showPageProgress: boolean;
  disableDoubleTapZoom?: boolean;
  readingDirection: 'ltr' | 'rtl';
  readingMode: 'auto' | 'vertical' | 'paged';
  keepScreenAwake?: boolean;
}
