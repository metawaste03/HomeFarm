import React, { createContext, useCallback, useContext, useEffect, useState, ReactNode } from 'react';
import { teamService, type TeamPerson } from '../services/team';
import { useFarm } from './FarmContext';

/** Names of the people on the farms this person runs (entries only store a user id). */
interface TeamContextType {
    teamMembers: { userId: string; name: string }[]; // on a team now
    peopleOn: (farmId: string) => { userId: string; name: string }[];
    nameOf: (userId: string | null | undefined) => string;
    refreshTeam: () => Promise<void>;
}

const TeamContext = createContext<TeamContextType | undefined>(undefined);

export const TeamProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const { farms } = useFarm();
    const [people, setPeople] = useState<(TeamPerson & { farmId: string })[]>([]);
    const farmIds = farms.map(f => String(f.id)).join(',');

    const refreshTeam = useCallback(async () => {
        try {
            const lists = await Promise.all(farmIds.split(',').filter(Boolean).map(async id => (await teamService.people(id)).map(p => ({ ...p, farmId: id }))));
            setPeople(lists.flat());
        } catch (error) {
            console.error('Error loading team:', error);
        }
    }, [farmIds]);
    useEffect(() => { refreshTeam(); }, [refreshTeam]);

    const active = new Map<string, string>();
    for (const p of people) if (p.role) active.set(p.user_id, p.name);

    return (
        <TeamContext.Provider value={{
            teamMembers: [...active].map(([userId, name]) => ({ userId, name })),
            peopleOn: farmId => people.filter(p => p.role && p.farmId === farmId).map(p => ({ userId: p.user_id, name: p.name })),
            nameOf: id => people.find(p => p.user_id === id)?.name || 'Unknown',
            refreshTeam,
        }}>
            {children}
        </TeamContext.Provider>
    );
};

export const useTeam = () => {
    const context = useContext(TeamContext);
    if (!context) throw new Error('useTeam must be used within a TeamProvider');
    return context;
};
