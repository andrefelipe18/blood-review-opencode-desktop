# AGENTS.md

Cliente de Git dentro do OpenCode Desktop, no estilo do GitHub Desktop. O uso, a instalação e a tabela de pastas estão no [README](README.md). Para **instalar** o plugin, siga "Instruções para agentes" lá; este arquivo é para quem **altera** o código.

## Regras

- Repositório **público**: nada de caminhos pessoais, tokens, nomes de projetos privados ou prints com dados reais em código, commits ou exemplos.
- O motor é em Blood e a tela, em TypeScript. Lógica de Git, GitHub e GitLab fica em `engine/`; a tela só mostra e pede.
- O nome mostrado ao usuário é **Review**. O id do plugin é `blood-review`: mudá-lo perde as preferências salvas.
- Textos em português simples.
- Usa o `gh` e o `glab` com o login do usuário. Não peça nem guarde tokens.

## Comandos

```sh
bun run types                      # tipos
bun run engine                     # confere e compila o motor
bash scripts/install.sh            # compila e instala a tela
bash scripts/install.sh --gui      # só a tela
echo '{"op":"status","dir":"'"$PWD"'"}' | ./bin/blood-review   # testa uma operação
```

O motor novo vale na próxima operação, sem reiniciar o OpenCode. A tela precisa de `/reload` no Desktop. Mudança em `src/` precisa reiniciar o OpenCode, o que interrompe as sessões: avise o usuário antes.

## Cuidados

- **Operações que mudam o repositório** passam pela fila de `src/index.ts`, uma por vez em cada pasta. Só leituras e chamadas de rede entram em `FREE`.
- **Teste em repositório descartável**, nunca no projeto do usuário. Descartar, reordenar, juntar e forçar envio perdem trabalho e pedem confirmação na tela.
- **Nomes e caminhos do usuário** podem começar com `-` ou ter espaços, acentos e colchetes: não podem virar opção nem padrão do Git.
- **Projetos do Windows** (`/mnt/c/...`) usam o Git do Windows, que é mais lento.
- **GitLab** trata "fechado" e "mesclado" como estados separados. A lista junta os dois e ordena pela atualização.
- **Tela:** todo valor lido no desenho entra na versão do `view.Memo`. Não chame RPC durante o desenho.
- **Tela cheia** é uma janela do plugin, e só uma fica aberta por vez. Os formulários do plugin a fecham, e o laço de `cover()` a reabre. Para sair dela, use `uncover()`.

## Antes de entregar

1. `bun run types` e, se o motor mudou, `bun run engine`.
2. Rode a operação alterada em um repositório de teste.
3. Confira a tela no Desktop, no painel e em tela cheia. Diga o que não foi conferido.
