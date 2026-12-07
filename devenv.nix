{ pkgs, ... }:

{
  # https://devenv.sh/languages/
  languages.javascript = {
    enable = true;
    package = pkgs.nodejs_26 // {
      corepack = pkgs.corepack.override { nodejs-slim = pkgs.nodejs-slim_26; };
    };
    corepack.enable = true;
  };
}
