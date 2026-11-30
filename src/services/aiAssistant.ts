export interface AiInsight {
  id: string;
  text: string;
  source: "auto" | "manual";
  sentAt: number;
  own: boolean;
}

export interface AiAssistantSnapshot {
  insights: AiInsight[];
  listening: boolean;
}

const MAX_INSIGHTS = 100;

const INITIAL: AiAssistantSnapshot = {
  insights: [],
  listening: false,
};

class AiAssistantService {
  private readonly listeners = new Set<() => void>();
  private state: AiAssistantSnapshot = INITIAL;

  getSnapshot = (): AiAssistantSnapshot => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  setListening = (listening: boolean): void => {
    this.setState({ listening });
  };

  toggleListening = (): void => {
    this.setState({ listening: !this.state.listening });
  };

  addInsight = (insight: AiInsight): void => {
    this.setState({
      insights: [...this.state.insights, insight].slice(-MAX_INSIGHTS),
    });
  };

  reset = (): void => {
    this.state = { ...INITIAL };
    this.emit();
  };

  private setState(patch: Partial<AiAssistantSnapshot>): void {
    this.state = { ...this.state, ...patch };
    this.emit();
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

export const aiAssistant = new AiAssistantService();