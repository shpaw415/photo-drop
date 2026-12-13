# Photo Drop

Un lien public pour recevoir les photos d'un coéquipier : il ouvre le lien,
glisse-dépose (ou colle avec Ctrl+V) son image, et la photo arrive dans
l'onglet **Photo Drop** du tableau de bord open-bot.

## Ce que fait le plugin

- **Lien public** — Config → Plugins → photo-drop → endpoint public
  (`…/hooks/<userId>/photo-drop/`). La page s'ouvre sans compte : dépôt par
  glisser-déposer, clic ou collage, barre de progression, confirmation,
  interface française ou anglaise selon le navigateur.
- **Galerie propriétaire** — l'onglet Photo Drop du tableau de bord montre
  les photos reçues (miniatures, taille, date) avec téléchargement et
  suppression ; elle se rafraîchit automatiquement toutes les 10 secondes.
- **Validation stricte** — extension acceptée (png, jpg, jpeg, gif, webp,
  bmp, heic, heif, avif) **et** octets magiques vérifiés : un fichier qui ne
  ressemble pas à une image est refusé ; les noms sont nettoyés et préfixés
  d'un horodatage (pas d'écrasement, pas de traversée de répertoire).
- **Mot de passe optionnel** — réglage `upload_password` (secret) : quand il
  est défini, les invités doivent le saisir sur la page pour envoyer ; vide,
  le lien reste libre.
- **Mentions `@image-drop/<nom>`** — dans le composer du chat, taper
  `@image-drop/` liste les photos reçues (taille, date) ; la mention résout
  vers le fichier de l'inbox et l'agent l'affiche dans la conversation.

## Limites

- Taille max par photo : réglage `max_mb` (défaut 25 Mo, plage 1–200).
- 30 envois par heure au total, partagés entre tous les invités du lien.
- **Quota total de la boîte** : réglage `max_total_mb` (défaut 500 Mo) — au-delà,
  les nouveaux envois sont **refusés** (message « boîte pleine ») jusqu'à ce
  que le propriétaire supprime des photos ; le disque ne peut pas se remplir
  par le lien public, et personne ne peut forcer la suppression des photos
  existantes.
- La galerie affiche au plus les 500 photos les plus récentes.

## Confidentialité et stockage

- Les photos sont stockées **localement et en clair** dans
  `~/.open-bot/pages-data/photo-drop/inbox/` ; aucun appel externe, aucun
  service tiers, aucune clé API.
- Au-delà du quota `max_total_mb`, les nouveaux envois sont refusés jusqu'à
  ce que le propriétaire fasse de la place dans la galerie — aucune photo
  n'est supprimée automatiquement.
- Traite le lien public comme un secret : quiconque le connaît peut déposer
  des images dans la boîte (dans les limites ci-dessus).

## Développement (résumé)

Après toute modification : conseil de revue (`ob-plugin council start`),
tests (`bun test`), installation locale
(`ob-plugin install --path ~/plugins-create/photo-drop`), puis publication
(`ob-plugin publish`). La skill plugin-creator détaille le processus.
