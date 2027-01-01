class NPC {
	public index: number;
	public type: number;
	public life: number;
	public generation?: number;

	constructor (index: number, type: number, life: number, generation?: number) {
		this.index = index;
		this.type = type;
		this.life = life;
		this.generation = generation;
	}
};

export default NPC;
