# Review para o OpenCode Desktop

Um GitHub Desktop dentro do [OpenCode Desktop](https://opencode.ai). O motor de Git é escrito em [Blood](https://github.com/anomalyco/blood) e a tela, em TypeScript.

Projeto independente, sem vínculo com o GitHub ou com o OpenCode.

## O que faz

- **Tela:** ao lado do chat ou em tela cheia, lembrando a última escolha.
- **Repositórios:** encontra os projetos da sua pasta de usuário, no WSL e no Windows, e volta ao último aberto. Projetos do Windows usam o Git do Windows.
- **Alterações:** diff lado a lado, commit de arquivos escolhidos, alterar o último commit, descartar e stash.
- **Histórico:** desfazer, reverter, cherry-pick, juntar e reordenar commits, também arrastando.
- **Branches:** filtrar, criar, renomear, excluir, trocar e mesclar.
- **Worktrees:** criar, trocar e remover.
- **Remoto:** clonar, buscar, puxar, enviar e publicar branch.
- **Pull requests do GitHub e merge requests do GitLab:** abrir, ler o diff, comentar (também em uma linha), responder, resolver conversas, aprovar, mesclar e fechar.

## Instalar com um agente

Cole no seu agente:

```text
Instale o plugin Review no meu OpenCode Desktop seguindo a seção "Instruções para agentes" de https://github.com/andrefelipe18/blood-review-opencode-desktop
```

## Instruções para agentes

O plugin tem duas partes: a do **servidor** do OpenCode, que roda o Git, e a **tela**, que roda no Desktop. Faça tudo na máquina do servidor. Se o Desktop é do Windows e o servidor fica no WSL, use o terminal do WSL.

### 1. Conferir os requisitos

| Requisito | Conferir | Se faltar |
|---|---|---|
| Linux x86-64/arm64, WSL ou macOS 15+ em Apple Silicon | `uname -sm` | Pare e avise: não há suporte a servidor em Windows puro |
| Git | `git --version` | Instale pelo gerenciador de pacotes |
| Bun | `bun --version` | <https://bun.sh> |
| Clang 16 ou mais novo | `clang --version` ou `clang-20 --version` | Ubuntu/Debian: `sudo apt install clang`; macOS: `xcode-select --install` |
| Blood | `~/.blood/bin/blood --version` | Veja abaixo |

Peça autorização ao usuário antes de usar `sudo`. Para instalar o Blood:

```sh
curl -fsSLO https://github.com/anomalyco/blood/raw/HEAD/tools/install/install.sh
sh install.sh
```

### 2. Baixar e compilar

Use uma pasta permanente, porque o servidor carrega o plugin direto dela:

```sh
git clone https://github.com/andrefelipe18/blood-review-opencode-desktop.git ~/.local/share/blood-review
cd ~/.local/share/blood-review
bun install --frozen-lockfile
bash scripts/install.sh
```

O script compila `bin/blood-review`. No WSL, também copia a tela para `.config/opencode/plugins/blood-review`, no perfil do usuário do Windows. No Linux e no macOS, o Desktop usa a tela desta pasta: não a copie para `~/.config/opencode/plugins`, porque o id repetido impede o plugin de carregar.

### 3. Registrar no servidor

Abra `~/.config/opencode/opencode.jsonc` (ou `opencode.json`), faça uma cópia de segurança e acrescente o **caminho absoluto** da pasta em `plugins`. Mantenha o que já existe no arquivo:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/home/usuario/.local/share/blood-review"]
}
```

O OpenCode recarrega a configuração sozinho.

### 4. Conferir

```sh
echo '{"op":"status","dir":"'"$PWD"'"}' | ./bin/blood-review
```

A resposta precisa ter `"ok":true`. Depois peça ao usuário para:

1. aprovar o plugin **Review** se o Desktop perguntar (ele pede acesso a `server-rpc`);
2. abrir uma sessão em uma pasta com Git e clicar em **Review** na barra lateral, ou digitar `/review`.

Se a tela não aparecer, feche e abra o Desktop.

### 5. Pull requests (opcional)

Usa os programas oficiais, com o login do próprio usuário. Eles precisam estar no `PATH` do servidor:

- GitHub: [`gh`](https://cli.github.com), depois `gh auth login`
- GitLab: [`glab`](https://gitlab.com/gitlab-org/cli), depois `glab auth login`

O login é interativo: peça ao usuário para fazê-lo. Não peça nem guarde tokens.

### Atualizar

```sh
cd ~/.local/share/blood-review && git pull && bun install --frozen-lockfile && bash scripts/install.sh
```

O Desktop pode pedir a aprovação de novo.

### Remover

Tire o caminho da lista `plugins` e apague a pasta do projeto. No WSL, apague também a pasta `plugins/blood-review` do Windows.

## Desenvolvimento

| Pasta | Conteúdo |
|---|---|
| `engine/` | Motor em Blood: recebe um pedido em JSON e chama `git`, `gh` ou `glab` |
| `src/` | Plugin do servidor, que liga a tela ao motor por RPC |
| `gui/` | Tela do Desktop |

`bun run types` confere os tipos e `bun run engine` compila o motor. No WSL, `bash scripts/install.sh --gui` copia só a tela.

Feito e testado com OpenCode Desktop 2.6.7 e Blood 0.0.22. A API de tela do OpenCode é experimental e pode mudar.

## Licença

[MIT](LICENSE)
