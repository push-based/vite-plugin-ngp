```bash title="One project, by name"
npm install -D @push-based/vite-plugin-ngp
nx g @push-based/vite-plugin-ngp:convert shop --dry-run
```

```json title="apps/shop/project.json, abridged"
{
  "targets": {
    "build": {
      "executor": "nx:run-commands",
      "options": {
        "command": "vite build",
        "cwd": "{projectRoot}"
      }
    },
    "serve": {
      "executor": "nx:run-commands",
      "options": {
        "command": "vite",
        "cwd": "{projectRoot}"
      }
    }
  }
}
```
