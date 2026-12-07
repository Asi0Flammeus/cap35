# Cap 35

Entraînement au code de la route : examens blancs de 40 questions, séries par thème, « chantier » des erreurs à réparer. Chaque élève a un compte ; ses résultats sont enregistrés sur le serveur pour qu'il les retrouve sur tous ses appareils et pour que l'administrateur voie les statistiques.

En ligne : https://cap35.alysis.cat

Les questions et les images ne viennent pas de la banque officielle : les images ont été générées par une IA, les questions écrites puis vérifiées par des IA à partir du texte du Code de la route. Il peut rester des erreurs.

## Fonctionnement

- **Hors ligne d'abord.** L'interface (`public/`) est une PWA sans dépendance. L'état de jeu vit dans `localStorage`, un par compte. Chaque examen et chaque réponse entre dans une file d'envoi, vidée vers `POST /api/sync` dès qu'il y a du réseau. Les envois sont idempotents (identifiant client `cid`).
- **Le serveur recorrige tout.** Il ne fait jamais confiance au score envoyé : chaque réponse est recorrigée avec `public/bank.json`.
- **Comptes.** Nom d'utilisateur et mot de passe, formulaires HTML classiques pour que les gestionnaires de mots de passe proposent d'enregistrer. Session de 400 jours, prolongée à chaque visite. Pas d'e-mail : un administrateur réinitialise un mot de passe depuis `/admin`.
- **Administration.** `/admin` (statistiques par compte, examens, questions les plus ratées, remarques), réservé aux comptes marqués administrateurs en base (`users.is_admin`). Dans l'onglet Infos, un administrateur peut activer le « Mode annotation » (calque Alysis, `admin/annot.js`) pour poser des remarques sur un écran. Ces fichiers ne sont servis qu'aux administrateurs.

## Lancer

Bun 1.4.5 ou plus, aucune dépendance npm (`bun:sqlite` et `Bun.password` sont intégrés).

```sh
bun test                      # tests du serveur
ADMIN_USERS=moi bun src/main.ts  # http://localhost:4455
bun src/cli.ts admin moi        # crée le compte administrateur (mot de passe affiché une fois) ou donne le droit
```

Ou avec Docker : `docker compose up --build`.

| Variable | Rôle |
| --- | --- |
| `PORT` | port d'écoute (4455) |
| `DB_PATH` | fichier SQLite (`data/cap35.db`) |
| `PUBLIC_ORIGIN` | origine exacte du site, vérifiée sur chaque POST (`https://cap35.alysis.cat`) |
| `ADMIN_USERS` | noms réservés aux administrateurs, séparés par des virgules : l'inscription publique les refuse |
| `ANNOTATIONS_TOKEN` | jeton (32 caractères ou plus) pour `GET /api/admin/annotations?since=<date ISO>` en `Authorization: Bearer` ; absent, seul le cookie admin ouvre cette route |

Le droit d'administration ne s'obtient jamais par l'inscription : `bun src/cli.ts admin <nom>` le donne (et crée le compte s'il n'existe pas), `bun src/cli.ts unadmin <nom>` le retire. En production (awp) : `docker exec cap35-app-1 bun src/cli.ts admin <nom>`. Un administrateur ne peut pas en supprimer un autre depuis `/admin`.

## Sécurité

- Mots de passe hachés en argon2id (`Bun.password`), 10 caractères minimum, jamais journalisés ni renvoyés. Message d'erreur identique pour un nom inconnu et un mauvais mot de passe, même coût de calcul.
- Limites : 30 essais de connexion par IP sur 15 minutes ; 8 échecs par compte et par IP sur 15 minutes, et 100 échecs par compte et par heure toutes IP confondues ; 20 créations de compte par IP et par heure, 30 par jour au total. Une adresse IPv6 compte pour sa /64.
- Jeton de session de 256 bits, stocké haché (SHA-256), cookie `__Host-cap35` `HttpOnly; Secure; SameSite=Lax`, renouvelé à la connexion, supprimé à la déconnexion. Chaque POST vérifie l'en-tête `Origin`.
- CSP stricte sans script inline, `nosniff`, `Referrer-Policy: same-origin`, `frame-ancestors 'none'`, HSTS. Requêtes SQL toutes paramétrées ; tout texte utilisateur est échappé au rendu.
- Seuls les fichiers de `public/` sont servis (liste blanche construite au démarrage) ; la base vit hors de ce dossier.
- Conteneur non root, système de fichiers en lecture seule sauf `/data`.

## Déploiement

Sur awp, par tirage (`awp-deploy`), configuration dans `centaur-infra/deploy/awp/sites/prod/cap35/`.

## Licence

MIT.
