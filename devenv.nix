{
  lib,
  pkgs,
  ...
}:

let
  # Playwright's own browser downloads are built for Ubuntu and need system
  # libraries that non-NixOS Linux machines don't ship. nixpkgs builds the same
  # browsers against nixpkgs libraries instead, so they run anywhere.
  #
  # The two have to agree on browser revisions, so package.json pins
  # `playwright` to the version of playwright-driver below. When nixpkgs bumps
  # playwright-driver, bump `playwright` to match.
  linux = pkgs.stdenv.hostPlatform.isLinux;

  playwrightFonts = pkgs.makeFontsConf {
    fontDirectories = [
      pkgs.noto-fonts
      pkgs.dejavu_fonts
    ];
  };
in
{
  # https://devenv.sh/languages/
  languages.javascript = {
    enable = true;
    package = pkgs.nodejs_26 // {
      corepack = pkgs.corepack.override { nodejs-slim = pkgs.nodejs-slim_26; };
    };
    corepack.enable = true;
  };

  packages = lib.optionals linux [
    # WebKitGTK finds no EGL driver to dispatch to without one on the search
    # path, and aborts with "Could not create EGL display".
    pkgs.mesa
    pkgs.playwright-driver.browsers
  ];

  env = {
    PLAYWRIGHT_BROWSERS_PATH = lib.mkIf linux "${pkgs.playwright-driver.browsers}";
    # Nothing to download once the browsers come from the store.
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = lib.mkIf linux "1";
    # nixpkgs' libglvnd cannot see the host's EGL vendor configs.
    __EGL_VENDOR_LIBRARY_DIRS = lib.mkIf linux "${pkgs.mesa}/share/glvnd/egl_vendor.d";
    FONTCONFIG_FILE = lib.mkIf linux "${playwrightFonts}";
  };
}
